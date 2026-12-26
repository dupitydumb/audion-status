// Zero-dependency Discord webhook notifier with KV + in-memory state deduplication

const ALERT_STATE_KEY = 'audion:status:discord_alert_state:v1';
const WEBHOOK_TIMEOUT_MS = 5000;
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
  downIds: [],
  downNames: {},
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

  return {
    invalid: false,
    url,
    statusPageUrl,
    mention,
    alertOnDegraded,
  };
}

function getKvConfig() {
  const url = (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '').trim();
  return url && token ? { url, token } : null;
}

async function readAlertState() {
  const kv = getKvConfig();
  if (!kv) return { ...memoryAlertState, downIds: [...memoryAlertState.downIds], downNames: { ...memoryAlertState.downNames } };

  try {
    const res = await fetch(`${kv.url}/get/${encodeURIComponent(ALERT_STATE_KEY)}`, {
      headers: { Authorization: `Bearer ${kv.token}` },
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return { ...memoryAlertState };
    const data = await res.json();
    if (!data?.result) return { downIds: [], downNames: {}, lastSentAt: 0 };
    const parsed = typeof data.result === 'string' ? JSON.parse(data.result) : data.result;
    return {
      downIds: Array.isArray(parsed.downIds) ? parsed.downIds : [],
      downNames: parsed.downNames && typeof parsed.downNames === 'object' ? parsed.downNames : {},
      lastSentAt: typeof parsed.lastSentAt === 'number' ? parsed.lastSentAt : 0,
    };
  } catch {
    return { ...memoryAlertState };
  }
}

async function writeAlertState(state) {
  memoryAlertState = {
    downIds: [...state.downIds],
    downNames: { ...state.downNames },
    lastSentAt: state.lastSentAt,
  };

  const kv = getKvConfig();
  if (!kv) return;

  try {
    await fetch(`${kv.url}/set/${encodeURIComponent(ALERT_STATE_KEY)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${kv.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(state),
      signal: AbortSignal.timeout(3000),
    });
  } catch {
    // Keep in-memory state if KV write fails
  }
}

export function buildDiscordPayload(result, affectedComponents, { event, recoveredNames = [], config }) {
  const host = (result.targets?.apiUrl || 'api.audionplayer.com').replace(/^https?:\/\//, '');
  const timestamp = new Date(result.checkedAt || Date.now()).toISOString();

  if (event === 'recovered') {
    const recoveredList = recoveredNames.length
      ? recoveredNames.join(', ')
      : 'All monitored services';
    const fields = result.components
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
      ? 'One or more Audion endpoints failed live server-side health checks.'
      : 'One or more Audion endpoints reported elevated latency or partial degradation.',
    color: hasOutage ? COLOR_OUTAGE : COLOR_DEGRADED,
    fields: affectedComponents.slice(0, 10).map((c) => {
      const statusLabel = c.status === 'outage' ? 'Outage' : 'Degraded';
      const detail = c.error || (c.statusCode ? `HTTP ${c.statusCode}` : 'Check failed');
      const latency = c.latencyMs != null ? `${c.latencyMs} ms` : 'n/a';
      return {
        name: `${c.name} (${statusLabel})`,
        value: `Endpoint: \`${c.endpoint}\`\nDetail: \`${detail}\` (${latency})`,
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

export async function notifyDiscordIfNeeded(result, { fetchImpl = fetch } = {}) {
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
  const currentIds = affected.map((c) => c.id).sort();
  const prev = await readAlertState();
  const prevSet = new Set(prev.downIds);

  // Determine if a notification should be sent:
  // 1. A newly affected service appeared (transition UP -> DOWN or additional service down)
  // 2. Previously affected services are now all operational (transition DOWN -> UP)
  const hasNewlyDown = currentIds.some((id) => !prevSet.has(id));
  const hasRecovered = currentIds.length === 0 && prev.downIds.length > 0;

  if (!hasNewlyDown && !hasRecovered) {
    // If a subset of services recovered while others remain down, shrink tracked state silently
    if (currentIds.length > 0 && currentIds.length < prev.downIds.length) {
      await writeAlertState({
        downIds: currentIds,
        downNames: Object.fromEntries(affected.map((c) => [c.id, c.name])),
        lastSentAt: prev.lastSentAt,
      });
    }
    return {
      sent: false,
      event: currentIds.length > 0 ? 'suppressed_ongoing' : 'operational',
      reason: currentIds.length > 0 ? 'already_notified' : 'all_operational',
    };
  }

  const event = hasRecovered ? 'recovered' : 'down';
  const recoveredNames = hasRecovered
    ? prev.downIds.map((id) => prev.downNames[id] || id)
    : [];
  const payload = buildDiscordPayload(result, affected, { event, recoveredNames, config });

  try {
    const res = await fetchImpl(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { sent: false, event, reason: `discord_http_${res.status}` };
    }

    const nextState = hasRecovered
      ? { downIds: [], downNames: {}, lastSentAt: Date.now() }
      : {
          downIds: currentIds,
          downNames: Object.fromEntries(affected.map((c) => [c.id, c.name])),
          lastSentAt: Date.now(),
        };
    await writeAlertState(nextState);

    return { sent: true, event, affectedCount: affected.length };
  } catch (err) {
    return {
      sent: false,
      event,
      reason: err instanceof Error ? err.message : 'webhook_request_failed',
    };
  }
}

export function _resetMemoryAlertStateForTests() {
  memoryAlertState = { downIds: [], downNames: {}, lastSentAt: 0 };
}
