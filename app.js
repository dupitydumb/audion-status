const LOCAL_HISTORY_KEY = 'audion_status_local_history_v1';
const THEME_STORAGE_KEY = 'audion-color-scheme';
const REFRESH_INTERVAL_SEC = 30;

let countdown = REFRESH_INTERVAL_SEC;
let isFetching = false;
let lastData = null;
let lastHistory = [];

const $ = (id) => document.getElementById(id);

function getSlotCount() {
  if (window.innerWidth < 640) return 30;
  if (window.innerWidth < 960) return 45;
  return 60;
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
  if (themeColorMeta) themeColorMeta.content = normalized === 'dark' ? '#131311' : '#F6F4EE';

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

  if (lastHistory.length >= 2) {
    requestAnimationFrame(() => drawLatencyChart(lastHistory));
  }
}

function formatUptime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return 'Unavailable';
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
    apiMs: data.components.find((c) => c.id === 'api')?.latencyMs ?? null,
    dbMs: data.components.find((c) => c.id === 'database')?.latencyMs ?? null,
    states: Object.fromEntries(data.components.map((c) => [c.id, c.status])),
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

function renderHero(data) {
  const banner = $('hero-banner');
  banner.dataset.state = data.overall;
  $('hero-error-actions').hidden = true;

  const stateLabels = {
    operational: 'Operational',
    degraded: 'Degraded',
    outage: 'Outage',
  };

  const titles = {
    operational: 'All Systems Operational',
    degraded: 'Partial Service Degradation',
    outage: 'Service Outage Detected',
  };

  const subs = {
    operational: 'Audion Cloud Sync, PostgreSQL, Billing, Funding, Telemetry, and Web Portal responded normally.',
    degraded: 'One or more Audion services reported elevated response times or partial errors.',
    outage: 'Core Audion API or PostgreSQL failed live server-side verification.',
  };

  $('hero-state-label').textContent = stateLabels[data.overall] || 'Status unknown';
  $('hero-title').textContent = titles[data.overall] || 'Status Unknown';
  $('hero-sub').textContent = subs[data.overall] || '';
  $('hero-version').textContent = data.server?.version ? `v${data.server.version}` : 'API offline';
  $('hero-checked').textContent = formatTime(data.checkedAt);

  if (data.targets?.apiUrl) {
    const host = data.targets.apiUrl.replace(/^https?:\/\//, '');
    $('target-host').textContent = host;
    $('footer-api').textContent = host;
  }
  if (data.targets?.webUrl) {
    $('web-portal-link').href = data.targets.webUrl;
    $('footer-web-link').href = data.targets.webUrl;
    $('footer-web-link').textContent = data.targets.webUrl.replace(/^https?:\/\//, '');
  }
}

function renderKpis(data, historyPoints, persistent) {
  const apiComp = data.components.find((c) => c.id === 'api');
  const dbComp = data.components.find((c) => c.id === 'database');

  $('kpi-api-ms').textContent = apiComp && apiComp.latencyMs != null ? `${apiComp.latencyMs} ms` : 'Unavailable';
  $('kpi-db-ms').textContent = dbComp && dbComp.latencyMs != null ? `${dbComp.latencyMs} ms` : 'Unavailable';
  $('kpi-uptime').textContent = formatUptime(data.server?.uptimeMs);

  const total = historyPoints.length;
  const okCount = historyPoints.filter((p) => p.overall === 'operational').length;
  const pct = total > 0 ? ((okCount / total) * 100).toFixed(2) : null;

  $('kpi-availability').textContent = pct ? `${pct}%` : 'Pending';
  $('kpi-history-mode').textContent = persistent
    ? `Persistent KV (${total} checks)`
    : `Browser session (${total} check${total === 1 ? '' : 's'})`;
}

function renderComponents(data, historyPoints) {
  const container = $('component-list');
  const slots = getSlotCount();
  const recent = historyPoints.slice(-slots);
  const padCount = Math.max(0, slots - recent.length);

  const grouped = new Map();
  for (const comp of data.components) {
    const groupName = comp.group || 'Services';
    if (!grouped.has(groupName)) grouped.set(groupName, []);
    grouped.get(groupName).push(comp);
  }

  const groupBlocks = [];
  for (const [groupName, comps] of grouped.entries()) {
    const itemsHtml = comps
      .map((comp) => {
        const bars = [];
        for (let i = 0; i < padCount; i++) {
          bars.push(
            `<span class="spark-bar" data-slot="${i}" data-info="No sample recorded for this slot"></span>`,
          );
        }
        recent.forEach((pt, idx) => {
          const st = pt.states?.[comp.id] || pt.overall || 'operational';
          const info = `${formatTime(pt.ts)}: ${formatStatusLabel(st)}`;
          bars.push(
            `<span class="spark-bar ${escapeHtml(st)}" data-slot="${padCount + idx}" data-info="${escapeHtml(info)}"></span>`,
          );
        });

        const compOk = recent.filter((p) => (p.states?.[comp.id] || p.overall) === 'operational').length;
        const compPct = recent.length > 0 ? `${((compOk / recent.length) * 100).toFixed(1)}% operational` : 'No history yet';
        const latencyText = comp.latencyMs != null ? `${comp.latencyMs} ms` : 'Unavailable';
        const errNote = comp.error ? ` | ${escapeHtml(comp.error)}` : '';
        const defaultInspect = recent.length
          ? `Latest (${formatTime(recent[recent.length - 1].ts)}): ${formatStatusLabel(comp.status)}`
          : 'Waiting for checks';

        return `
          <li class="component-row">
            <div class="comp-top">
              <div class="comp-info">
                <span class="comp-name">${escapeHtml(comp.name)}</span>
                <span class="comp-endpoint mono">${escapeHtml(comp.endpoint)}${errNote}</span>
              </div>
              <div class="comp-right">
                <span class="comp-latency mono">${escapeHtml(latencyText)}</span>
                <span class="status-badge ${escapeHtml(comp.status)}">
                  <span class="legend-mark legend-mark-${escapeHtml(comp.status)}" aria-hidden="true"></span>
                  <span>${escapeHtml(formatStatusLabel(comp.status))}</span>
                </span>
              </div>
            </div>
            <div
              class="spark-track"
              style="--slots: ${slots}"
              tabindex="0"
              role="group"
              aria-label="${escapeHtml(comp.name)} uptime history. Use Left and Right arrow keys to inspect individual checks."
              data-active-index="${slots - 1}"
            >
              ${bars.join('')}
            </div>
            <div class="spark-foot mono">
              <span>${recent.length ? escapeHtml(formatTime(recent[0].ts)) : 'Window start'}</span>
              <span class="spark-inspect" data-default="${escapeHtml(defaultInspect)}">${escapeHtml(defaultInspect)}</span>
              <span>${escapeHtml(compPct)}</span>
            </div>
          </li>
        `;
      })
      .join('');

    groupBlocks.push(`
      <div class="service-group">
        <h3 class="service-group-title">${escapeHtml(groupName)}</h3>
        <ul class="service-list" role="list">
          ${itemsHtml}
        </ul>
      </div>
    `);
  }

  container.innerHTML = groupBlocks.join('');
}

function selectSparkBar(track, bar) {
  if (!track || !bar) return;
  const prev = track.querySelector('.spark-bar.is-selected');
  if (prev && prev !== bar) prev.classList.remove('is-selected');
  bar.classList.add('is-selected');
  track.dataset.activeIndex = bar.dataset.slot || '0';

  const row = track.closest('.component-row');
  const inspectEl = row ? row.querySelector('.spark-inspect') : null;
  if (inspectEl && bar.dataset.info) {
    inspectEl.textContent = bar.dataset.info;
  }
}

function clearSparkSelection(track) {
  if (!track) return;
  const prev = track.querySelector('.spark-bar.is-selected');
  if (prev) prev.classList.remove('is-selected');
  const row = track.closest('.component-row');
  const inspectEl = row ? row.querySelector('.spark-inspect') : null;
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
  const list = $('incident-list');

  if (!activeProblems.length && !pastProblems.length) {
    list.innerHTML = `
      <div class="state-notice">
        <p class="state-notice-title">No incidents recorded in this window</p>
        <p class="state-notice-body">All 6 monitored services passed their recent probes. Automatic checks run every 30 seconds, or use Check now to test again.</p>
      </div>
    `;
    return;
  }

  const rows = [];
  for (const comp of activeProblems) {
    rows.push(`
      <li class="incident-item">
        <div class="incident-item-head">
          <div class="incident-item-title">
            <span class="status-badge ${escapeHtml(comp.status)}">
              <span class="legend-mark legend-mark-${escapeHtml(comp.status)}" aria-hidden="true"></span>
              <span>${escapeHtml(formatStatusLabel(comp.status))}</span>
            </span>
            <span>${escapeHtml(comp.name)}</span>
          </div>
          <span class="incident-time mono">Active now</span>
        </div>
        <p class="incident-detail mono">${escapeHtml(comp.error || `HTTP ${comp.statusCode}`)}</p>
      </li>
    `);
  }

  for (const pt of pastProblems) {
    rows.push(`
      <li class="incident-item">
        <div class="incident-item-head">
          <div class="incident-item-title">
            <span class="status-badge ${escapeHtml(pt.overall)}">
              <span class="legend-mark legend-mark-${escapeHtml(pt.overall)}" aria-hidden="true"></span>
              <span>${escapeHtml(formatStatusLabel(pt.overall))}</span>
            </span>
            <span>Recorded ${escapeHtml(formatStatusLabel(pt.overall).toLowerCase())} check</span>
          </div>
          <span class="incident-time mono">${escapeHtml(formatTime(pt.ts))}</span>
        </div>
      </li>
    `);
  }

  list.innerHTML = `<ul class="incident-list" role="list">${rows.join('')}</ul>`;
}

function renderEndpoints(data) {
  const groups = data.server?.endpoints || [];
  const totalMethods = groups.reduce((acc, g) => acc + (Array.isArray(g.methods) ? g.methods.length : 0), 0);
  $('endpoint-count').textContent = groups.length ? `${groups.length} groups, ${totalMethods} routes` : 'Unavailable';

  const grid = $('endpoint-grid');
  if (!groups.length) {
    grid.innerHTML = `
      <div class="state-notice">
        <p class="state-notice-title">Route directory unavailable</p>
        <p class="state-notice-body">The Core API /status endpoint did not return a route table. Run Check now once the API recovers.</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = groups
    .map((g) => {
      const routeCount = Array.isArray(g.methods) ? g.methods.length : 0;
      return `
      <div class="endpoint-card">
        <div class="endpoint-card-top">
          <span class="endpoint-prefix mono">${escapeHtml(g.prefix)}</span>
          <span class="endpoint-routes mono">${routeCount} ${routeCount === 1 ? 'route' : 'routes'}</span>
        </div>
        <div class="endpoint-group-name">${escapeHtml(g.group)}</div>
      </div>
    `;
    })
    .join('');
}

function computeAvg(values) {
  const valid = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!valid.length) return null;
  const sum = valid.reduce((a, b) => a + b, 0);
  return Math.round(sum / valid.length);
}

function drawLatencyChart(historyPoints) {
  const canvas = $('latency-chart');
  const emptyEl = $('chart-empty');
  const summaryEl = $('chart-summary');
  if (!canvas || !canvas.parentElement) return;

  const apiSeries = historyPoints.map((p) => (typeof p.apiMs === 'number' ? p.apiMs : null));
  const dbSeries = historyPoints.map((p) => (typeof p.dbMs === 'number' ? p.dbMs : null));

  const latestApi = apiSeries[apiSeries.length - 1];
  const latestDb = dbSeries[dbSeries.length - 1];
  const avgApi = computeAvg(apiSeries);
  const avgDb = computeAvg(dbSeries);

  summaryEl.textContent =
    `API RTT: ${latestApi != null ? `${latestApi} ms latest` : 'unavailable'}` +
    `${avgApi != null ? `, ${avgApi} ms avg` : ''}. ` +
    `PostgreSQL: ${latestDb != null ? `${latestDb} ms latest` : 'unavailable'}` +
    `${avgDb != null ? `, ${avgDb} ms avg` : ''}.`;

  if (historyPoints.length < 2) {
    canvas.hidden = true;
    emptyEl.hidden = false;
    return;
  }

  canvas.hidden = false;
  emptyEl.hidden = true;

  const isDark = getCurrentScheme() === 'dark';
  const styles = getComputedStyle(document.documentElement);
  const readToken = (name, fallback) => styles.getPropertyValue(name).trim() || fallback;
  const gridColor = readToken(isDark ? '--rule-dark' : '--rule-light', isDark ? '#34332E' : '#D5D0C3');
  const labelColor = readToken(isDark ? '--ink-2-dark' : '--ink-2-light', isDark ? '#B2ADA0' : '#525049');
  const apiColor = readToken(isDark ? '--ok-bar-dark' : '--ok-bar-light', isDark ? '#4AD981' : '#146C43');
  const dbColor = readToken(isDark ? '--db-line-dark' : '--db-line-light', isDark ? '#7AB3FF' : '#1D4ED8');
  const surfaceColor = readToken(isDark ? '--surface-dark' : '--surface-light', isDark ? '#1B1B18' : '#FDFCF8');

  const dpr = window.devicePixelRatio || 1;
  // Clear prior inline width so shrinking viewports never inflate container measurement
  canvas.style.width = '0px';
  const stageWidth = Math.floor(canvas.parentElement.clientWidth - 32);
  const W = Math.max(220, stageWidth);
  const H = 190;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const numericValues = [...apiSeries, ...dbSeries].filter((v) => typeof v === 'number');
  const maxVal = Math.max(...numericValues, 40);
  const roundedMax = Math.ceil(maxVal / 20) * 20;

  const padLeft = 52;
  const padRight = 10;
  const padTop = 14;
  const padBottom = 24;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;
  const xStep = plotW / (historyPoints.length - 1);

  ctx.font = '11px "IBM Plex Mono", ui-monospace, monospace';
  ctx.fillStyle = labelColor;
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;

  for (let i = 0; i <= 2; i++) {
    const ratio = i / 2;
    const y = padTop + plotH * ratio;
    const msVal = Math.round(roundedMax * (1 - ratio));

    ctx.beginPath();
    ctx.moveTo(padLeft, Math.round(y) + 0.5);
    ctx.lineTo(W - padRight, Math.round(y) + 0.5);
    ctx.stroke();

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${msVal}ms`, padLeft - 8, y);
  }

  // X-axis start and end time labels
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(formatTime(historyPoints[0].ts), padLeft, H - padBottom + 8);
  ctx.textAlign = 'right';
  ctx.fillText(formatTime(historyPoints[historyPoints.length - 1].ts), W - padRight, H - padBottom + 8);

  const plotLine = (series, strokeColor, dashed = false) => {
    const pts = [];
    series.forEach((v, idx) => {
      if (typeof v === 'number') {
        pts.push([
          padLeft + idx * xStep,
          padTop + (1 - v / roundedMax) * plotH,
        ]);
      }
    });
    if (pts.length < 2) return;

    ctx.save();
    ctx.beginPath();
    if (dashed) ctx.setLineDash([5, 4]);
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = strokeColor;
    ctx.lineWidth = 2.25;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    // Terminal marker dot at latest sample
    const [lastX, lastY] = pts[pts.length - 1];
    ctx.beginPath();
    ctx.arc(lastX, lastY, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = strokeColor;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = surfaceColor;
    ctx.stroke();
  };

  plotLine(apiSeries, apiColor, false);
  plotLine(dbSeries, dbColor, true);
}

function renderFetchError(err) {
  const msg = err instanceof Error ? err.message : 'Monitor endpoint unreachable.';
  const banner = $('hero-banner');
  banner.dataset.state = 'outage';
  $('hero-state-label').textContent = 'Check failed';
  $('hero-title').textContent = 'Unable to Run Health Check';
  $('hero-sub').textContent = `${msg} Verify network connectivity or retry the probe below.`;
  $('hero-error-actions').hidden = false;

  if (!lastData) {
    $('component-list').innerHTML = `
      <div class="state-notice" role="alert">
        <p class="state-notice-title">Live service probes could not complete</p>
        <p class="state-notice-body">${escapeHtml(msg)} Use Check now or Retry health check to try again.</p>
      </div>
    `;
    $('incident-count').textContent = 'Check failed';
    $('incident-list').innerHTML = `
      <div class="state-notice" role="alert">
        <p class="state-notice-title">Incident feed unavailable</p>
        <p class="state-notice-body">The monitor could not fetch /api/check. Retry once your connection is restored.</p>
      </div>
    `;
  }
}

async function fetchStatus() {
  if (isFetching) return;
  isFetching = true;

  const btn = $('refresh-btn');
  const retryBtn = $('retry-btn');
  btn.disabled = true;
  btn.textContent = 'Checking...';
  if (retryBtn) retryBtn.disabled = true;
  $('hero-banner').setAttribute('aria-busy', 'true');

  try {
    const res = await fetch('/api/check', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Monitor returned HTTP ${res.status}.`);
    const data = await res.json();

    const persistent = Boolean(data.history?.persistent && data.history.points?.length);
    const historyPoints = persistent ? data.history.points : appendLocalHistory(data);
    lastData = data;
    lastHistory = historyPoints;

    renderHero(data);
    renderKpis(data, historyPoints, persistent);
    renderComponents(data, historyPoints);
    renderIncidents(data, historyPoints);
    renderEndpoints(data);
    drawLatencyChart(historyPoints);
  } catch (err) {
    renderFetchError(err);
  } finally {
    isFetching = false;
    btn.disabled = false;
    btn.textContent = 'Check now';
    if (retryBtn) retryBtn.disabled = false;
    $('hero-banner').removeAttribute('aria-busy');
    countdown = REFRESH_INTERVAL_SEC;
    $('refresh-countdown').textContent = `Next check in ${countdown}s`;
  }
}

// Event delegation for spark-bar hover, tap, and keyboard navigation
$('component-list').addEventListener('pointerover', (e) => {
  const bar = e.target.closest('.spark-bar');
  if (!bar) return;
  selectSparkBar(bar.closest('.spark-track'), bar);
});

$('component-list').addEventListener('click', (e) => {
  const bar = e.target.closest('.spark-bar');
  if (!bar) return;
  selectSparkBar(bar.closest('.spark-track'), bar);
});

$('component-list').addEventListener('pointerleave', (e) => {
  const track = e.target.closest('.spark-track');
  if (track && document.activeElement !== track) {
    clearSparkSelection(track);
  }
}, true);

$('component-list').addEventListener('keydown', (e) => {
  const track = e.target.closest('.spark-track');
  if (!track) return;
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;

  e.preventDefault();
  const bars = Array.from(track.querySelectorAll('.spark-bar'));
  if (!bars.length) return;

  let idx = Number.parseInt(track.dataset.activeIndex || String(bars.length - 1), 10);
  if (e.key === 'ArrowLeft') idx = Math.max(0, idx - 1);
  if (e.key === 'ArrowRight') idx = Math.min(bars.length - 1, idx + 1);
  if (e.key === 'Home') idx = 0;
  if (e.key === 'End') idx = bars.length - 1;

  selectSparkBar(track, bars[idx]);
});

$('component-list').addEventListener('focusout', (e) => {
  const track = e.target.closest('.spark-track');
  if (track) clearSparkSelection(track);
});

// Theme toggle + cross-tab storage sync
$('theme-toggle').addEventListener('click', () => {
  const next = getCurrentScheme() === 'dark' ? 'light' : 'dark';
  applyScheme(next, { persist: true });
});

window.addEventListener('storage', (e) => {
  if (e.key === THEME_STORAGE_KEY) {
    applyScheme(e.newValue === 'dark' ? 'dark' : 'light', { persist: false });
  }
});

// Manual check triggers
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
    renderComponents(lastData, lastHistory);
  }
  if (lastHistory.length >= 2) drawLatencyChart(lastHistory);
});

setInterval(() => {
  if (isFetching) return;
  countdown -= 1;
  if (countdown <= 0) {
    void fetchStatus();
  } else {
    $('refresh-countdown').textContent = `Next check in ${countdown}s`;
  }
}, 1000);

// Initialize theme button ARIA state and start first probe
applyScheme(getCurrentScheme(), { persist: false });
void fetchStatus();
