// Zero-dependency Discord webhook notifier with 3-minute sustained outage threshold
// and KV + in-memory state deduplication

const ALERT_STATE_KEY = 'audion:status:discord_alert_state:v1';
const WEBHOOK_TIMEOUT_MS = 5000;
const DEFAULT_MIN_OUTAGE_SEC = 180;
const ALLOWED_WEBHOOK_PREFIXES = [
  'https://discord.com/api/webhooks/',
  'https://discordapp.com/api/webhooks/',
  'https://canary.discord.com/api/webhooks/',
  'https://ptb.discord.com/api/webhooks/',
];

const COLOR_OUTAGE = 0xb42318;
const COLOR_DEGRADED = 0xb45d00;
const COLOR_RECOVERED = 0x146c43;

let memoryAlertState = {
  firstDownAt: {},
  alertedIds: [],
  alertedNames: {},
  lastSentAt: 0,
};

function getWebhookConfig() {
  const url = (process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (!url) return null;
  const isValid = ALLOWED_WEBHOOK_PREFIXES.some((prefix) => url.startsWith(prefix));
  if (!isValid) return { invalid: true, url: null };

  const statusPageUrl = (process.env.DISCORD_STATUS_PAGE_URL || '').trim() || null;
  const mention = (process.env.DISCORD_MENTION || '').trim() || null;
  const alertOnDegraded = (process.env.DISCORD_ALERT_ON_DEGRADED || '').trim().toLowerCase() === 'true';

  const rawMinSec = process.env.DISCORD_MIN_OUTAGE_SEC;
  const parsedMinSec = rawMinSec !== undefined && rawMinSec !== '' ? Number.parseInt(rawMinSec, 10) : DEFAULT_MIN_OUTAGE_SEC;
  const minOutageMs = Number.isFinite(parsedMinSec) && parsedMinSec >= 0
    ? parsedMinSec * 1000
    : DEFAULT_MIN_OUTAGE_SEC * 1000;

  return {
    invalid: false,
    url,
    statusPageUrl,
    mention,
    alertOnDegraded,
    minOutageMs,
  };
}

function getKvConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

function cloneState(state) {
  return {
    firstDownAt: { ...(state.firstDownAt || {}) },
    alertedIds: [...(state.alertedIds || [])],
    alertedNames: { ...(state.alertedNames || {}) },
    lastSentAt: typeof state.lastSentAt === 'number' ? state.lastSentAt : 0,
  };
}

function normalizeParsedState(parsed) {
  const alertedIds = Array.isArray(parsed.alertedIds)
    ? parsed.alertedIds
    : Array.isArray(parsed.downIds)
    ? parsed.downIds
    : [];
  const alertedNames = parsed.alertedNames && typeof parsed.alertedNames === 'object'
    ? parsed.alertedNames
    : parsed.downNames && typeof parsed.downNames === 'object'
    ? parsed.downNames
    : {};
  const firstDownAt = parsed.firstDownAt && typeof parsed.firstDownAt === 'object'
    ? parsed.firstDownAt
    : {};
  return {
    firstDownAt,
    alertedIds,
    alertedNames,
    lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : 0,
  };
}

async function readAlertState() {
  const kv = getKvConfig();
  if (!kv) return cloneState(memoryAlertState);

  try {
    const res = await fetch(`${kv.url}/get/${encodeURIComponent(ALERT_STATE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return cloneState(memoryAlertState);
    const data = await res.json();
    if (!data?.result) {
      return { firstDownAt: {}, alertedIds: [], alertedNames: {}, lastSentAt: 0 };
    }
    const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    return normalizeParsedState(parsed);
  } catch {
    return cloneState(memoryAlertState);
  }
}

async function writeAlertState(state) {
  memoryAlertState = cloneState(state);

  const kv = getKvConfig();
  if (!kv) return;

  try {
    await fetch(`${kv.url}/set/${encodeURIComponent(ALERT_STATE_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(memoryAlertState),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Keep in-memory state if KV write fails
  }
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (min > 0 && sec > 0) return `${min}m ${sec}s`;
  if (min > 0) return `${min}m`;
  return `${sec}s`;
}

export function buildDiscordPayload(
  result,
  affectedComponents,
  { event, recoveredNames = [], firstDownAt = {}, now = Date.now(), config },
) {
  const host = (result.targets?.apiUrl || 'api.audionplayer.com').replace(/^https?:\/\//, '');
  const timestamp = new Date(result.checkedAt || now).toISOString();

  if (event === 'recovered') {
    const recoveredList = recoveredNames.length
      ? recoveredNames.join(', ')
      : 'All monitored services';
    const fields = (result.components || [])
      .filter((c) => recoveredNames.includes(c.name) || recoveredNames.length === 0)
      .slice(0, 6)
      .map((c) => ({
        name: c.name,
        value: `Status: Operational | Latency: ${c.latencyMs != null ? `${c.latencyMs} ms` : 'n/a'}`,
        inline: false,
      }));

    const embed = {
      title: 'Audion Services Recovered',
      description: `Back to operational: ${recoveredList}.`,
      color: COLOR_RECOVERED,
      fields,
      footer: { text: `Audion Status Monitor | ${host}` },
      timestamp,
    };
    if (config.statusPageUrl) embed.url = config.statusPageUrl;

    return {
      username: 'Audion Status',
      embeds: [embed],
    };
  }

  const hasOutage = affectedComponents.some((c) => c.status === 'outage');
  const count = affectedComponents.length;
  const noun = count === 1 ? 'service' : 'services';

  const embed = {
    title: hasOutage
      ? `Audion Service Outage (${count} ${noun} down)`
      : `Audion Service Degraded (${count} ${noun} affected)`,
    description: hasOutage
      ? 'One or more Audion endpoints remained down past the outage threshold.'
      : 'One or more Audion endpoints remained degraded past the alert threshold.',
    color: hasOutage ? COLOR_OUTAGE : COLOR_DEGRADED,
    fields: affectedComponents.slice(0, 10).map((c) => {
      const statusLabel = c.status === 'outage' ? 'Outage' : 'Degraded';
      const detail = c.error || (c.statusCode ? `HTTP ${c.statusCode}` : 'Check failed');
      const latency = c.latencyMs != null ? `${c.latencyMs} ms` : 'n/a';
      const started = firstDownAt[c.id];
      const downFor = typeof started === 'number' ? formatDuration(now - started) : '0s';
      return {
        name: `${c.name} (${statusLabel})`,
        value: `Endpoint: \`${c.endpoint}\`\nDetail: \`${detail}\` (${latency}) | Down for: ${downFor}`,
        inline: false,
      };
    }),
    footer: { text: `Audion Status Monitor | ${host}` },
    timestamp,
  };
  if (config.statusPageUrl) embed.url = config.statusPageUrl;

  const payload = {
    username: 'Audion Status',
    embeds: [embed],
  };
  if (config.mention) {
    payload.content = config.mention;
  }
  return payload;
}

function mapsEqual(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => a[k] === b[k]);
}

function arraysEqual(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export async function notifyDiscordIfNeeded(result, { fetchImpl = fetch, now = Date.now() } = {}) {
  const config = getWebhookConfig();
  if (!config) {
    return { sent: false, event: 'none', reason: 'webhook_not_configured' };
  }
  if (config.invalid) {
    return { sent: false, event: 'none', reason: 'invalid_webhook_url' };
  }

  const affected = (result.components || []).filter(
    (c) => c.status === 'outage' || (config.alertOnDegraded && c.status === 'degraded'),
  );
  const affectedById = new Map(affected.map((c) => [c.id, c]));
  const prev = await readAlertState();

  // Track first-seen down timestamp only for currently affected components
  const nextFirstDownAt = {};
  for (const comp of affected) {
    nextFirstDownAt[comp.id] =
      typeof prev.firstDownAt[comp.id] === 'number' ? prev.firstDownAt[comp.id] : now;
  }

  // Only components down for at least minOutageMs (default 3 minutes) qualify for Discord alerts
  const eligible = affected.filter((c) => now - nextFirstDownAt[c.id] >= config.minOutageMs);
  const eligibleIds = eligible.map((c) => c.id).sort();
  const prevAlertedSet = new Set(prev.alertedIds);

  const hasNewlyEligible = eligibleIds.some((id) => !prevAlertedSet.has(id));
  const hasRecoveredFromAlert = affected.length === 0 && prev.alertedIds.length > 0;

  if (!hasNewlyEligible && !hasRecoveredFromAlert) {
    // Keep only still-down IDs in alertedIds so a recovered service alerts again if it drops later
    const nextAlertedIds = prev.alertedIds.filter((id) => affectedById.has(id));
    const nextAlertedNames = Object.fromEntries(
      nextAlertedIds.map((id) => [id, prev.alertedNames[id] || affectedById.get(id)?.name || id]),
    );

    const stateChanged =
      !mapsEqual(prev.firstDownAt, nextFirstDownAt) ||
      !arraysEqual(prev.alertedIds, nextAlertedIds);

    if (stateChanged) {
      await writeAlertState({
        firstDownAt: nextFirstDownAt,
        alertedIds: nextAlertedIds,
        alertedNames: nextAlertedNames,
        lastSentAt: prev.lastSentAt,
      });
    }

    if (affected.length === 0) {
      return { sent: false, event: 'operational', reason: 'all_operational' };
    }
    if (eligibleIds.length === 0) {
      return {
        sent: false,
        event: 'pending_outage',
        reason: 'below_min_outage_duration',
        pendingIds: affected.map((c) => c.id).sort(),
      };
    }
    return { sent: false, event: 'suppressed_ongoing', reason: 'already_notified' };
  }

  const event = hasRecoveredFromAlert ? 'recovered' : 'down';
  const recoveredNames = hasRecoveredFromAlert
    ? prev.alertedIds.map((id) => prev.alertedNames[id] || id)
    : [];
  const payload = buildDiscordPayload(result, eligible, {
    event,
    recoveredNames,
    firstDownAt: nextFirstDownAt,
    now,
    config,
  });

  try {
    const res = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });

    if (!res.ok) {
      // Still persist firstDownAt so sustained duration tracking is not lost
      if (!mapsEqual(prev.firstDownAt, nextFirstDownAt)) {
        await writeAlertState({
          firstDownAt: nextFirstDownAt,
          alertedIds: prev.alertedIds,
          alertedNames: prev.alertedNames,
          lastSentAt: prev.lastSentAt,
        });
      }
      return { sent: false, event, reason: `discord_http_${res.status}` };
    }

    const nextState = hasRecoveredFromAlert
      ? { firstDownAt: {}, alertedIds: [], alertedNames: {}, lastSentAt: now }
      : {
          firstDownAt: nextFirstDownAt,
          alertedIds: eligibleIds,
          alertedNames: Object.fromEntries(eligible.map((c) => [c.id, c.name])),
          lastSentAt: now,
        };
    await writeAlertState(nextState);

    return { sent: true, event, affectedCount: eligible.length };
  } catch (err) {
    return {
      sent: false,
      event,
      reason: err instanceof Error ? err.message : 'webhook_request_failed',
    };
  }
}

export function _resetMemoryAlertStateForTests() {
  memoryAlertState = { firstDownAt: {}, alertedIds: [], alertedNames: {}, lastSentAt: 0 };
}
