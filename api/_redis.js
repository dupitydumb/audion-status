// Shared Redis client supporting REDIS_URL (TCP/TLS) and Upstash/Vercel KV REST APIs

import { createClient } from 'redis';

const REDIS_TIMEOUT_MS = 4000;

let cachedClient = null;
let cachedUrl = null;
let connectingPromise = null;

function getBackendConfig() {
  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (redisUrl) {
    return { type: 'tcp', url: redisUrl };
  }

  const restUrl = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const restToken = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  if (restUrl && restToken) {
    return { type: 'rest', url: restUrl, token: restToken };
  }

  const kvUrl = (process.env.KV_URL || '').trim();
  if (kvUrl) {
    return { type: 'tcp', url: kvUrl };
  }

  return null;
}

export function isRedisConfigured() {
  return getBackendConfig() !== null;
}

function withTimeout(promise, ms = REDIS_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Redis timed out after ${ms}ms`)), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function destroyClient(client) {
  if (!client) return;
  if (cachedClient === client) {
    cachedClient = null;
  }
  try {
    client.destroy();
  } catch {
    // Ignore cleanup errors
  }
}

async function getTcpClient(url) {
  if (cachedClient && cachedUrl === url && cachedClient.isReady) {
    return cachedClient;
  }

  if (connectingPromise && cachedUrl === url) {
    return connectingPromise;
  }

  if (cachedClient && cachedUrl !== url) {
    destroyClient(cachedClient);
  }

  cachedUrl = url;
  const client = createClient({
    url,
    RESP: 2,
    disableClientInfo: true,
    maintNotifications: 'disabled',
    socket: {
      connectTimeout: REDIS_TIMEOUT_MS,
      reconnectStrategy: false,
    },
  });

  client.on('error', () => {
    // Prevent unhandled error crashes; failed/closed connections reconnect on next request
  });

  client.on('end', () => {
    if (cachedClient === client) {
      cachedClient = null;
    }
  });

  connectingPromise = withTimeout(client.connect(), REDIS_TIMEOUT_MS)
    .then(() => {
      cachedClient = client;
      return client;
    })
    .catch((err) => {
      destroyClient(client);
      throw err;
    })
    .finally(() => {
      connectingPromise = null;
    });

  return connectingPromise;
}

async function runTcp(url, fn) {
  let client = null;
  try {
    client = await getTcpClient(url);
    return await withTimeout(fn(client), REDIS_TIMEOUT_MS);
  } catch (err) {
    if (client && !client.isReady) {
      destroyClient(client);
    } else if (err instanceof Error && err.message.startsWith('Redis timed out')) {
      destroyClient(client);
    }
    throw err;
  }
}

export async function redisGet(key) {
  const cfg = getBackendConfig();
  if (!cfg) return { ok: false, value: null };

  if (cfg.type === 'tcp') {
    try {
      const value = await runTcp(cfg.url, (client) => client.get(key));
      return { ok: true, value: value ?? null };
    } catch {
      return { ok: false, value: null };
    }
  }

  try {
    const res = await fetch(`${cfg.url}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${cfg.token}` },
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, value: null };
    const data = await res.json();
    return { ok: true, value: data?.result ?? null };
  } catch {
    return { ok: false, value: null };
  }
}

export async function redisSet(key, value) {
  const cfg = getBackendConfig();
  if (!cfg) return false;

  const strValue = typeof value === 'string' ? value : JSON.stringify(value);

  if (cfg.type === 'tcp') {
    try {
      const result = await runTcp(cfg.url, (client) => client.set(key, strValue));
      return result === 'OK';
    } catch {
      return false;
    }
  }

  try {
    const res = await fetch(`${cfg.url}/set/${encodeURIComponent(key)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: strValue,
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function redisSetNxEx(key, value, ttlSec) {
  const cfg = getBackendConfig();
  if (!cfg) return false;

  const strValue = String(value);

  if (cfg.type === 'tcp') {
    try {
      const result = await runTcp(cfg.url, (client) =>
        client.set(key, strValue, {
          condition: 'NX',
          expiration: { type: 'EX', value: ttlSec },
        }),
      );
      return result === 'OK';
    } catch {
      return false;
    }
  }

  try {
    const res = await fetch(
      `${cfg.url}/set/${encodeURIComponent(key)}/${encodeURIComponent(strValue)}?NX=true&EX=${ttlSec}`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      },
    );
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return data?.result === 'OK';
  } catch {
    return false;
  }
}

export async function redisLRange(key, start, stop) {
  const cfg = getBackendConfig();
  if (!cfg) return null;

  if (cfg.type === 'tcp') {
    try {
      const items = await runTcp(cfg.url, (client) => client.lRange(key, start, stop));
      return Array.isArray(items) ? items : [];
    } catch {
      return null;
    }
  }

  try {
    const res = await fetch(
      `${cfg.url}/lrange/${encodeURIComponent(key)}/${start}/${stop}`,
      {
        headers: { Authorization: `Bearer ${cfg.token}` },
        signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
      },
    );
    if (!res.ok) return null;
    const data = await res.json();
    return Array.isArray(data?.result) ? data.result : [];
  } catch {
    return null;
  }
}

export async function redisLPushTrim(key, value, maxLen) {
  const cfg = getBackendConfig();
  if (!cfg) return false;

  const strValue = typeof value === 'string' ? value : JSON.stringify(value);

  if (cfg.type === 'tcp') {
    try {
      await runTcp(cfg.url, (client) =>
        client
          .multi()
          .lPush(key, strValue)
          .lTrim(key, 0, maxLen - 1)
          .exec(),
      );
      return true;
    } catch {
      return false;
    }
  }

  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['LPUSH', key, strValue],
        ['LTRIM', key, 0, maxLen - 1],
      ]),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function _closeRedisForTests() {
  const client = cachedClient;
  cachedClient = null;
  cachedUrl = null;
  connectingPromise = null;
  if (client) {
    try {
      if (client.isOpen) {
        await client.close();
      } else {
        client.destroy();
      }
    } catch {
      try {
        client.destroy();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
