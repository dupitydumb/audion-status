const LOCAL_HISTORY_KEY = 'audion_status_local_history_v1';
const THEME_STORAGE_KEY = 'audion-color-scheme';
const REFRESH_INTERVAL_MS = 30000;

let isFetching = false;
let lastData = null;
let lastHistory = [];
let lastPersistent = false;

const $ = (id) => document.getElementById(id);

const STATUS_ICONS = {
  operational:
    '<svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="7" fill="currentColor"/><path fill="none" stroke="var(--bg-canvas)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M4.8 8.2 7 10.4 11.4 5.8"/></svg>',
  degraded:
    '<svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15"><path fill="currentColor" d="M8 1.4 14.8 13.8H1.2L8 1.4Z"/><path fill="none" stroke="var(--bg-canvas)" stroke-width="1.6" stroke-linecap="round" d="M8 5.6v3.5M8 11.6h.01"/></svg>',
  outage:
    '<svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15"><rect x="1.5" y="1.5" width="13" height="13" rx="2" fill="currentColor"/><path fill="none" stroke="var(--bg-canvas)" stroke-width="1.7" stroke-linecap="round" d="M5.4 5.4 10.6 10.6M10.6 5.4 5.4 10.6"/></svg>',
};

const BANNER_ICONS = {
  loading:
    '<svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 3"/></svg>',
  operational:
    '<svg viewBox="0 0 20 20" width="20" height="20"><circle cx="10" cy="10" r="8.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6.2 10.3 8.8 12.9 14 7.5"/></svg>',
  degraded:
    '<svg viewBox="0 0 20 20" width="20" height="20"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" d="M10 2.4 18.2 16.8H1.8L10 2.4Z"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M10 7.4v4.4M10 14.4h.01"/></svg>',
  outage:
    '<svg viewBox="0 0 20 20" width="20" height="20"><rect x="2.2" y="2.2" width="15.6" height="15.6" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" d="M7 7 13 13M13 7 7 13"/></svg>',
};

function getSlotCount() {
  if (window.innerWidth < 520) return 24;
  if (window.innerWidth < 768) return 32;
  return 45;
}

function getCurrentScheme() {
  const meta = document.querySelector('meta[name="color-scheme"]');
  return meta && meta.content === 'dark' ? 'dark' : 'light';
}

function applyScheme(scheme, { persist = false } = {}) {
  const normalized = scheme === 'dark' ? 'dark' : 'light';
  const schemeMeta = document.querySelector('meta[name="color-scheme"]');
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');

  if (schemeMeta) schemeMeta.content = normalized;
  if (themeColorMeta) themeColorMeta.content = normalized === 'dark' ? '#101211' : '#FFFFFF';

  if (persist) {
    try {
      if (normalized === 'dark') {
        localStorage.setItem(THEME_STORAGE_KEY, 'dark');
      } else {
        localStorage.removeItem(THEME_STORAGE_KEY);
      }
    } catch {
      // Ignore storage errors when site data is restricted
    }
  }
}

function formatUptime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'n/a';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h ${m % 60}m`;
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

function formatTime(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return 'Unknown time';
  }
}

function formatStatusLabel(status) {
  if (status === 'operational') return 'Operational';
  if (status === 'degraded') return 'Degraded';
  if (status === 'outage') return 'Outage';
  return 'Unknown';
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function loadLocalHistory() {
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(-60) : [];
  } catch {
    return [];
  }
}

function appendLocalHistory(data) {
  const existing = loadLocalHistory();
  const compact = {
    ts: data.checkedAt,
    overall: data.overall,
    states: Object.fromEntries(data.components.map((c) => [c.id, c.status])),
    latencies: Object.fromEntries(data.components.map((c) => [c.id, c.latencyMs])),
  };
  const last = existing[existing.length - 1];
  const next = last && last.ts === compact.ts ? existing : [...existing, compact].slice(-60);
  try {
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

function renderBanner(data) {
  const banner = $('hero-banner');
  banner.dataset.state = data.overall;
  $('hero-icon').innerHTML = BANNER_ICONS[data.overall] || BANNER_ICONS.loading;
  $('retry-btn').hidden = true;
  $('refresh-btn').hidden = false;

  const titles = {
    operational: 'All Systems Operational',
    degraded: 'Partial Service Degradation',
    outage: 'Service Outage Detected',
  };

  const subs = {
    operational: 'All 6 monitored Audion services responded normally.',
    degraded: 'One or more Audion services reported slow responses or partial errors.',
    outage: 'Core Audion API or PostgreSQL failed live health verification.',
  };

  $('hero-title').textContent = titles[data.overall] || 'Status Unknown';
  $('hero-sub').textContent = subs[data.overall] || '';
  $('hero-checked').textContent = `Refreshed ${formatTime(data.checkedAt)}`;

  if (data.targets?.apiUrl) {
    const host = data.targets.apiUrl.replace(/^https?:\/\//, '');
    $('footer-api').textContent = host;
  }
  if (data.targets?.webUrl) {
    const webHost = data.targets.webUrl.replace(/^https?:\/\/(www\.)?/, '');
    $('web-portal-link').href = data.targets.webUrl;
    $('web-portal-link').textContent = webHost;
    $('footer-web-link').href = data.targets.webUrl;
    $('footer-web-link').textContent = webHost;
  }
}

function renderComponents(data, historyPoints, persistent) {
  const container = $('component-list');
  const slots = getSlotCount();
  const recent = historyPoints.slice(-slots);
  const padCount = Math.max(0, slots - recent.length);

  container.innerHTML = data.components
    .map((comp) => {
      const status = comp.status || 'operational';
      const icon = STATUS_ICONS[status] || STATUS_ICONS.operational;
      const latency = comp.latencyMs != null ? `${comp.latencyMs} ms` : 'n/a';
      const endpointLabel = String(comp.endpoint || '').replace(/^https?:\/\/(www\.)?/, '');
      const subText = comp.error ? comp.error : endpointLabel;

      const bars = [];
      for (let i = 0; i < padCount; i++) {
        bars.push(
          `<span class="uptime-bar" data-slot="${i}" data-info="No sample recorded"></span>`,
        );
      }
      recent.forEach((pt, idx) => {
        const st = pt.states?.[comp.id] || pt.overall || 'operational';
        const ptMs = pt.latencies?.[comp.id];
        const msPart = typeof ptMs === 'number' ? ` · ${ptMs} ms` : '';
        const info = `${formatTime(pt.ts)} · ${formatStatusLabel(st)}${msPart}`;
        bars.push(
          `<span class="uptime-bar ${escapeHtml(st)}" data-slot="${padCount + idx}" data-info="${escapeHtml(info)}"></span>`,
        );
      });

      const okCount = recent.filter((p) => (p.states?.[comp.id] || p.overall) === 'operational').length;
      const uptimePct = recent.length > 0 ? `${((okCount / recent.length) * 100).toFixed(1)}% uptime` : 'n/a';
      const defaultFoot = recent.length > 0 ? formatTime(recent[0].ts) : 'Window start';

      return `
        <li class="component-item">
          <div class="component-top">
            <div class="component-info">
              <span class="component-name">${escapeHtml(comp.name)}</span>
              <span class="component-sub mono">${escapeHtml(subText)}</span>
            </div>
            <div class="component-metrics">
              <span class="component-uptime mono">${escapeHtml(uptimePct)}</span>
              <span class="component-ms mono">${escapeHtml(latency)}</span>
              <span class="status-tag ${escapeHtml(status)}">
                ${icon}
                <span>${escapeHtml(formatStatusLabel(status))}</span>
              </span>
            </div>
          </div>
          <div
            class="uptime-bars"
            style="--slots: ${slots}"
            tabindex="0"
            role="group"
            aria-label="${escapeHtml(comp.name)} uptime history (${escapeHtml(uptimePct)}). Use Left and Right arrow keys to inspect checks."
            data-active-index="${slots - 1}"
          >
            ${bars.join('')}
          </div>
          <div class="uptime-foot mono">
            <span>${escapeHtml(defaultFoot)}</span>
            <span class="uptime-inspect" data-default="Now">Now</span>
          </div>
        </li>
      `;
    })
    .join('');

  const version = data.server?.version ? `v${data.server.version}` : 'API offline';
  const uptime = formatUptime(data.server?.uptimeMs);
  const total = historyPoints.length;
  const okCount = historyPoints.filter((p) => p.overall === 'operational').length;
  const availability = total > 0 ? `${((okCount / total) * 100).toFixed(2)}%` : 'n/a';
  const source = persistent
    ? `${total} saved check${total === 1 ? '' : 's'}`
    : `${total} session check${total === 1 ? '' : 's'}`;

  $('meta-strip').textContent =
    `Server ${version} · Uptime ${uptime} · Overall availability ${availability} (${source})`;
}

function selectBar(track, bar) {
  if (!track || !bar) return;
  const prev = track.querySelector('.uptime-bar.is-selected');
  if (prev && prev !== bar) prev.classList.remove('is-selected');
  bar.classList.add('is-selected');
  track.dataset.activeIndex = bar.dataset.slot || '0';

  const row = track.closest('.component-item');
  const inspectEl = row ? row.querySelector('.uptime-inspect') : null;
  if (inspectEl && bar.dataset.info) {
    inspectEl.textContent = bar.dataset.info;
  }
}

function clearBarSelection(track) {
  if (!track) return;
  const prev = track.querySelector('.uptime-bar.is-selected');
  if (prev) prev.classList.remove('is-selected');
  const row = track.closest('.component-item');
  const inspectEl = row ? row.querySelector('.uptime-inspect') : null;
  if (inspectEl && inspectEl.dataset.default) {
    inspectEl.textContent = inspectEl.dataset.default;
  }
}

function renderIncidents(data, historyPoints) {
  const activeProblems = data.components.filter((c) => c.status !== 'operational');
  const pastProblems = historyPoints
    .filter((p) => p.overall !== 'operational')
    .slice(-8)
    .reverse();

  $('incident-count').textContent = `${activeProblems.length} active`;
  const container = $('incident-list');

  if (!activeProblems.length && !pastProblems.length) {
    container.innerHTML =
      '<p class="quiet-note">No incidents reported in the current check window.</p>';
    return;
  }

  const rows = [];
  for (const comp of activeProblems) {
    const icon = STATUS_ICONS[comp.status] || STATUS_ICONS.outage;
    rows.push(`
      <li class="incident-row">
        <div class="incident-top">
          <span class="incident-title">
            <span class="status-tag ${escapeHtml(comp.status)}">${icon}<span>${escapeHtml(formatStatusLabel(comp.status))}</span></span>
            <span>${escapeHtml(comp.name)}</span>
          </span>
          <span class="incident-time mono">Active now</span>
        </div>
        <p class="incident-detail mono">${escapeHtml(comp.error || `HTTP ${comp.statusCode}`)}</p>
      </li>
    `);
  }

  for (const pt of pastProblems) {
    const icon = STATUS_ICONS[pt.overall] || STATUS_ICONS.degraded;
    rows.push(`
      <li class="incident-row">
        <div class="incident-top">
          <span class="incident-title">
            <span class="status-tag ${escapeHtml(pt.overall)}">${icon}<span>${escapeHtml(formatStatusLabel(pt.overall))}</span></span>
            <span>Recorded ${escapeHtml(formatStatusLabel(pt.overall).toLowerCase())} check</span>
          </span>
          <span class="incident-time mono">${escapeHtml(formatTime(pt.ts))}</span>
        </div>
      </li>
    `);
  }

  container.innerHTML = `<ul class="incident-list" role="list">${rows.join('')}</ul>`;
}

function renderFetchError(err) {
  const msg = err instanceof Error ? err.message : 'Status monitor unreachable.';
  const banner = $('hero-banner');
  banner.dataset.state = 'outage';
  $('hero-icon').innerHTML = BANNER_ICONS.outage;
  $('hero-title').textContent = 'Unable to Check Status';
  $('hero-sub').textContent = `${msg} Retry below or check your connection.`;
  $('hero-checked').textContent = 'Check failed';
  $('refresh-btn').hidden = true;
  $('retry-btn').hidden = false;

  if (!lastData) {
    $('component-list').innerHTML = `
      <li class="component-empty" role="alert">
        <p class="empty-title">Live service probes could not complete</p>
        <p class="empty-body">${escapeHtml(msg)} Press Retry in the banner above.</p>
      </li>
    `;
    $('meta-strip').textContent = 'Server summary unavailable.';
    $('incident-count').textContent = 'Unavailable';
    $('incident-list').innerHTML =
      '<p class="quiet-note" role="alert">Incident history could not load because /api/check failed.</p>';
  }
}

async function fetchStatus() {
  if (isFetching) return;
  isFetching = true;

  const refreshBtn = $('refresh-btn');
  const retryBtn = $('retry-btn');
  refreshBtn.disabled = true;
  refreshBtn.textContent = 'Checking...';
  retryBtn.disabled = true;
  $('hero-banner').setAttribute('aria-busy', 'true');

  try {
    const res = await fetch('/api/check', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Monitor returned HTTP ${res.status}.`);
    const data = await res.json();

    const persistent = Boolean(data.history?.persistent && data.history.points?.length);
    const historyPoints = persistent ? data.history.points : appendLocalHistory(data);
    lastData = data;
    lastHistory = historyPoints;
    lastPersistent = persistent;

    renderBanner(data);
    renderComponents(data, historyPoints, persistent);
    renderIncidents(data, historyPoints);
  } catch (err) {
    renderFetchError(err);
  } finally {
    isFetching = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = 'Refresh';
    retryBtn.disabled = false;
    $('hero-banner').removeAttribute('aria-busy');
  }
}

// Hover, tap, and keyboard inspection for per-API uptime columns
$('component-list').addEventListener('pointerover', (e) => {
  const bar = e.target.closest('.uptime-bar');
  if (!bar) return;
  selectBar(bar.closest('.uptime-bars'), bar);
});

$('component-list').addEventListener('click', (e) => {
  const bar = e.target.closest('.uptime-bar');
  if (!bar) return;
  selectBar(bar.closest('.uptime-bars'), bar);
});

$('component-list').addEventListener('pointerleave', (e) => {
  const track = e.target.closest('.uptime-bars');
  if (track && document.activeElement !== track) {
    clearBarSelection(track);
  }
}, true);

$('component-list').addEventListener('keydown', (e) => {
  const track = e.target.closest('.uptime-bars');
  if (!track) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;

  e.preventDefault();
  const bars = Array.from(track.querySelectorAll('.uptime-bar'));
  if (!bars.length) return;

  let idx = Number.parseInt(track.dataset.activeIndex || String(bars.length - 1), 10);
  if (e.key === 'ArrowLeft') idx = Math.max(0, idx - 1);
  if (e.key === 'ArrowRight') idx = Math.min(bars.length - 1, idx + 1);
  if (e.key === 'Home') idx = 0;
  if (e.key === 'End') idx = bars.length - 1;

  selectBar(track, bars[idx]);
});

$('component-list').addEventListener('focusout', (e) => {
  const track = e.target.closest('.uptime-bars');
  if (track) clearBarSelection(track);
});

$('theme-toggle').addEventListener('click', () => {
  const next = getCurrentScheme() === 'dark' ? 'light' : 'dark';
  applyScheme(next, { persist: true });
});

window.addEventListener('storage', (e) => {
  if (e.key === THEME_STORAGE_KEY) {
    applyScheme(e.newValue === 'dark' ? 'dark' : 'light', { persist: false });
  }
});

$('refresh-btn').addEventListener('click', () => {
  void fetchStatus();
});

$('retry-btn').addEventListener('click', () => {
  void fetchStatus();
});

let lastSlotCount = getSlotCount();
window.addEventListener('resize', () => {
  const nextSlots = getSlotCount();
  if (lastData && nextSlots !== lastSlotCount) {
    lastSlotCount = nextSlots;
    renderComponents(lastData, lastHistory, lastPersistent);
  }
});

setInterval(() => {
  if (!document.hidden) void fetchStatus();
}, REFRESH_INTERVAL_MS);

applyScheme(getCurrentScheme(), { persist: false });
void fetchStatus();
