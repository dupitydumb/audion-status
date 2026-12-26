// Shared probe & optional Upstash/Vercel KV history helper (zero external deps)

const PROBE_TIMEOUT_MS = 8000;
const HISTORY_KEY = 'audion:status:history:v1';
const MAX_HISTORY_POINTS = 90;

export function getTargetConfig() {
  const apiUrl = (process.env.AUDION_API_URL || 'https://api.audionplayer.com').replace(/\/+$/, '');
  const webUrl = (process.env.AUDION_WEB_URL || 'https://www.audionplayer.com').replace(/\/+$/, '');
  return { apiUrl, webUrl };
}

function getKvConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

async function probeUrl(url, { parseJson = false } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: parseJson ? 'application/json' : 'text/html,application/json,*/*',
        'User-Agent': 'Audion-Status-Monitor/1.0 (+vercel)',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const latencyMs = Date.now() - started;
    let json = null;
    if (parseJson) {
      try {
        json = await res.json();
      } catch {
        json = null;
      }
    }
    const ok = res.ok && (!parseJson || json !== null);
    return {
      ok,
      statusCode: res.status,
      latencyMs,
      json,
      error: ok ? null : `HTTP ${res.status}`,
    };
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg = err && err.name === 'TimeoutError'
      ? `Timed out after ${PROBE_TIMEOUT_MS}ms`
      : (err && err.message) || 'Network error';
    return {
      ok: false,
      statusCode: 0,
      latencyMs,
      json: null,
      error: msg,
    };
  }
}

export async function runStatusCheck() {
  const { apiUrl, webUrl } = getTargetConfig();
  const checkedAt = Date.now();

  const [statusRes, polarRes, fundingRes, telemetryRes, webRes] = await Promise.all([
    probeUrl(`${apiUrl}/status?format=json`, { parseJson: true }),
    probeUrl(`${apiUrl}/polar/plans`, { parseJson: true }),
    probeUrl(`${apiUrl}/funding/status`, { parseJson: true }),
    probeUrl(`${apiUrl}/telemetry/plugin/stats`, { parseJson: true }),
    probeUrl(webUrl, { parseJson: false }),
  ]);

  const statusPayload = statusRes.json || null;
  const dbInfo = statusPayload && statusPayload.database ? statusPayload.database : null;
  const dbOk = Boolean(statusRes.ok && dbInfo && dbInfo.status === 'up');
  const dbLatencyMs = dbInfo && typeof dbInfo.latencyMs === 'number' ? dbInfo.latencyMs : null;

  const apiState = !statusRes.ok
    ? 'outage'
    : statusPayload.status === 'ok'
    ? statusRes.latencyMs > 1500 ? 'degraded' : 'operational'
    : 'degraded';

  const dbState = !statusRes.ok
    ? 'outage'
    : dbOk
    ? (dbLatencyMs !== null && dbLatencyMs > 300 ? 'degraded' : 'operational')
    : 'outage';

  const classifySimple = (res) => {
    if (!res.ok) return 'outage';
    if (res.latencyMs > 2000) return 'degraded';
    return 'operational';
  };

  const components = [
    {
      id: 'api',
      name: 'Core API & Sync Server',
      group: 'Core Infrastructure',
      endpoint: '/status?format=json',
      status: apiState,
      statusCode: statusRes.statusCode,
      latencyMs: statusRes.latencyMs,
      error: statusRes.error,
    },
    {
      id: 'database',
      name: 'PostgreSQL Database',
      group: 'Core Infrastructure',
      endpoint: 'SELECT 1 (via /status)',
      status: dbState,
      statusCode: statusRes.statusCode,
      latencyMs: dbLatencyMs,
      error: !statusRes.ok ? 'API unreachable' : dbOk ? null : 'Database reported down',
    },
    {
      id: 'billing',
      name: 'Billing & Subscriptions (Polar)',
      group: 'Services',
      endpoint: '/polar/plans',
      status: classifySimple(polarRes),
      statusCode: polarRes.statusCode,
      latencyMs: polarRes.latencyMs,
      error: polarRes.error,
    },
    {
      id: 'funding',
      name: 'Funding & Public Metrics',
      group: 'Services',
      endpoint: '/funding/status',
      status: classifySimple(fundingRes),
      statusCode: fundingRes.statusCode,
      latencyMs: fundingRes.latencyMs,
      error: fundingRes.error,
    },
    {
      id: 'telemetry',
      name: 'Plugin Registry & Telemetry',
      group: 'Services',
      endpoint: '/telemetry/plugin/stats',
      status: classifySimple(telemetryRes),
      statusCode: telemetryRes.statusCode,
      latencyMs: telemetryRes.latencyMs,
      error: telemetryRes.error,
    },
    {
      id: 'web',
      name: 'Audion Web Portal',
      group: 'Web',
      endpoint: webUrl,
      status: classifySimple(webRes),
      statusCode: webRes.statusCode,
      latencyMs: webRes.latencyMs,
      error: webRes.error,
    },
  ];

  const hasCoreOutage = apiState === 'outage' || dbState === 'outage';
  const hasAnyOutage = components.some((c) => c.status === 'outage');
  const hasAnyDegraded = components.some((c) => c.status === 'degraded');

  const overall = hasCoreOutage
    ? 'outage'
    : hasAnyOutage || hasAnyDegraded
    ? 'degraded'
    : 'operational';

  return {
    checkedAt,
    overall,
    targets: { apiUrl, webUrl },
    server: statusPayload
      ? {
          version: statusPayload.version || null,
          uptimeMs: typeof statusPayload.uptimeMs === 'number' ? statusPayload.uptimeMs : null,
          endpoints: Array.isArray(statusPayload.endpoints) ? statusPayload.endpoints : [],
        }
      : null,
    components,
  };
}

export async function recordSnapshot(result) {
  const kv = getKvConfig();
  if (!kv) return false;

  const compact = {
    ts: result.checkedAt,
    overall: result.overall,
    apiMs: result.components.find((c) => c.id === 'api')?.latencyMs ?? null,
    dbMs: result.components.find((c) => c.id === 'database')?.latencyMs ?? null,
    states: Object.fromEntries(result.components.map((c) => [c.id, c.status])),
  };

  try {
    await fetch(`${kv.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['LPUSH', HISTORY_KEY, JSON.stringify(compact)],
        ['LTRIM', HISTORY_KEY, 0, MAX_HISTORY_POINTS - 1],
      ]),
      signal: AbortSignal.timeout(4000),
    });
    return true;
  } catch {
    return false;
  }
}

export async function readHistory() {
  const kv = getKvConfig();
  if (!kv) return { persistent: false, points: [] };

  try {
    const res = await fetch(`${kv.url}/lrange/${encodeURIComponent(HISTORY_KEY)}/0/${MAX_HISTORY_POINTS - 1}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { persistent: true, points: [] };
    const data = await res.json();
    const raw = Array.isArray(data?.result) ? data.result : [];
    const points = raw
      .map((item) => {
        try {
          return typeof item === 'string' ? JSON.parse(item) : item;
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
    return { persistent: true, points };
  } catch {
    return { persistent: true, points: [] };
  }
}
