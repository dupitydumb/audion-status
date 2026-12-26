const LOCAL_HISTORY_KEY = 'audion_status_local_history_v1';
const REFRESH_INTERVAL_SEC = 30;
const BAR_SLOTS = 60;

let countdown = REFRESH_INTERVAL_SEC;
let isFetching = false;
let lastHistory = [];

const $ = (id) => document.getElementById(id);

function formatUptime(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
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
    return '—';
  }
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
    return Array.isArray(parsed) ? parsed.slice(-BAR_SLOTS) : [];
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
  const next = last && last.ts === compact.ts ? existing : [...existing, compact].slice(-BAR_SLOTS);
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

  const titles = {
    operational: 'All Systems Operational',
    degraded: 'Partial Service Degradation',
    outage: 'Service Outage Detected',
  };

  const subs = {
    operational: 'Audion Cloud Sync, PostgreSQL, Billing, and Web Portal are responding normally.',
    degraded: 'One or more Audion services are experiencing elevated latency or partial errors.',
    outage: 'Core Audion API or PostgreSQL database failed live health verification.',
  };

  $('hero-title').textContent = titles[data.overall] || 'Status Unknown';
  $('hero-sub').textContent = subs[data.overall] || '';
  $('hero-version').textContent = data.server?.version ? `v${data.server.version}` : 'API Offline';
  $('hero-checked').textContent = `Last checked: ${formatTime(data.checkedAt)}`;

  if (data.targets?.apiUrl) {
    const host = data.targets.apiUrl.replace(/^https?:\/\//, '');
    $('target-host').textContent = `Monitoring ${host}`;
    $('footer-api').textContent = host;
  }
  if (data.targets?.webUrl) {
    $('web-portal-link').href = data.targets.webUrl;
  }
}

function renderKpis(data, historyPoints, persistent) {
  const apiComp = data.components.find((c) => c.id === 'api');
  const dbComp = data.components.find((c) => c.id === 'database');

  $('kpi-api-ms').textContent = apiComp && apiComp.latencyMs != null ? `${apiComp.latencyMs}ms` : '—';
  $('kpi-db-ms').textContent = dbComp && dbComp.latencyMs != null ? `${dbComp.latencyMs}ms` : '—';
  $('kpi-uptime').textContent = formatUptime(data.server?.uptimeMs);

  const total = historyPoints.length;
  const okCount = historyPoints.filter((p) => p.overall === 'operational').length;
  const pct = total > 0 ? ((okCount / total) * 100).toFixed(2) : '—';

  $('kpi-availability').textContent = total > 0 ? `${pct}%` : '—';
  $('kpi-history-mode').textContent = persistent
    ? `Persistent KV (${total} checks)`
    : `Browser session (${total} check${total === 1 ? '' : 's'})`;
}

function renderComponents(data, historyPoints) {
  const container = $('component-list');
  const slots = window.innerWidth <= 780 ? 30 : BAR_SLOTS;
  const recent = historyPoints.slice(-slots);
  const padCount = Math.max(0, slots - recent.length);

  container.innerHTML = data.components
    .map((comp) => {
      const bars = [];
      for (let i = 0; i < padCount; i++) {
        bars.push('<span class="spark-bar" title="No data yet"></span>');
      }
      for (const pt of recent) {
        const st = pt.states?.[comp.id] || pt.overall || 'operational';
        const title = `${formatTime(pt.ts)} — ${st}`;
        bars.push(`<span class="spark-bar ${escapeHtml(st)}" title="${escapeHtml(title)}"></span>`);
      }

      const compOk = recent.filter((p) => (p.states?.[comp.id] || p.overall) === 'operational').length;
      const compPct = recent.length > 0 ? `${((compOk / recent.length) * 100).toFixed(1)}% uptime` : '—';
      const latencyText = comp.latencyMs != null ? `${comp.latencyMs}ms` : '—';
      const errNote = comp.error ? ` · ${escapeHtml(comp.error)}` : '';

      return `
        <div class="component-row">
          <div class="comp-top">
            <div class="comp-info">
              <span class="comp-name">${escapeHtml(comp.name)}</span>
              <span class="comp-endpoint mono">${escapeHtml(comp.endpoint)}${errNote}</span>
            </div>
            <div class="comp-right">
              <span class="comp-latency mono">${escapeHtml(latencyText)}</span>
              <span class="status-pill ${escapeHtml(comp.status)}">${escapeHtml(comp.status)}</span>
            </div>
          </div>
          <div class="spark-bars" aria-label="${escapeHtml(comp.name)} uptime history">
            ${bars.join('')}
          </div>
          <div class="spark-foot mono">
            <span>${recent.length ? formatTime(recent[0].ts) : 'Older'}</span>
            <span>${escapeHtml(compPct)}</span>
            <span>Now</span>
          </div>
        </div>
      `;
    })
    .join('');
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
    list.innerHTML = '<div class="empty-state">All checks operational — no incidents detected.</div>';
    return;
  }

  const rows = [];
  for (const comp of activeProblems) {
    rows.push(`
      <div class="incident-item">
        <div class="incident-left">
          <span class="status-pill ${escapeHtml(comp.status)}">${escapeHtml(comp.status)}</span>
          <strong>${escapeHtml(comp.name)}</strong>
          <span class="incident-meta mono">${escapeHtml(comp.error || `HTTP ${comp.statusCode}`)}</span>
        </div>
        <span class="incident-meta mono">Active now</span>
      </div>
    `);
  }

  for (const pt of pastProblems) {
    rows.push(`
      <div class="incident-item">
        <div class="incident-left">
          <span class="status-pill ${escapeHtml(pt.overall)}">${escapeHtml(pt.overall)}</span>
          <span>Recorded ${escapeHtml(pt.overall)} snapshot</span>
        </div>
        <span class="incident-meta mono">${escapeHtml(formatTime(pt.ts))}</span>
      </div>
    `);
  }

  list.innerHTML = rows.join('');
}

function renderEndpoints(data) {
  const groups = data.server?.endpoints || [];
  const totalMethods = groups.reduce((acc, g) => acc + (Array.isArray(g.methods) ? g.methods.length : 0), 0);
  $('endpoint-count').textContent = groups.length ? `${groups.length} groups · ${totalMethods} routes` : 'Unavailable';

  const grid = $('endpoint-grid');
  if (!groups.length) {
    grid.innerHTML = '<div class="empty-state">Route directory unavailable while Core API is offline.</div>';
    return;
  }

  grid.innerHTML = groups
    .map(
      (g) => `
      <div class="endpoint-card">
        <div class="endpoint-group">
          <span class="mono">${escapeHtml(g.prefix)}</span>
          <span class="endpoint-count mono">${Array.isArray(g.methods) ? g.methods.length : 0} routes</span>
        </div>
        <div class="comp-endpoint">${escapeHtml(g.group)}</div>
      </div>
    `,
    )
    .join('');
}

function drawLatencyChart(historyPoints) {
  const canvas = $('latency-chart');
  if (!canvas || !canvas.parentElement) return;

  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(260, canvas.parentElement.clientWidth - 36);
  const H = 150;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const apiSeries = historyPoints.map((p) => (typeof p.apiMs === 'number' ? p.apiMs : 0));
  const dbSeries = historyPoints.map((p) => (typeof p.dbMs === 'number' ? p.dbMs : 0));

  if (apiSeries.length < 2) {
    ctx.fillStyle = 'rgba(255,255,255,0.03)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#8b8b8b';
    ctx.font = '12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Collecting latency samples… (updates every 30s)', W / 2, H / 2 + 4);
    return;
  }

  const maxVal = Math.max(...apiSeries, ...dbSeries, 50);
  const padY = 14;
  const xStep = W / (apiSeries.length - 1);

  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = padY + ((H - padY * 2) / 3) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  const plot = (series, stroke, fillBase) => {
    const pts = series.map((v, idx) => [
      idx * xStep,
      padY + (1 - v / maxVal) * (H - padY * 2),
    ]);

    ctx.beginPath();
    ctx.moveTo(pts[0][0], H);
    pts.forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.lineTo(pts[pts.length - 1][0], H);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, `${fillBase}0.22)`);
    grad.addColorStop(1, `${fillBase}0)`);
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
  };

  plot(apiSeries, '#1db954', 'rgba(29,185,84,');
  plot(dbSeries, '#60a5fa', 'rgba(96,165,250,');
}

async function fetchStatus() {
  if (isFetching) return;
  isFetching = true;
  const btn = $('refresh-btn');
  btn.disabled = true;

  try {
    const res = await fetch('/api/check', { cache: 'no-store' });
    if (!res.ok) throw new Error(`Monitor returned HTTP ${res.status}`);
    const data = await res.json();

    const persistent = Boolean(data.history?.persistent && data.history.points?.length);
    const historyPoints = persistent ? data.history.points : appendLocalHistory(data);
    lastHistory = historyPoints;

    renderHero(data);
    renderKpis(data, historyPoints, persistent);
    renderComponents(data, historyPoints);
    renderIncidents(data, historyPoints);
    renderEndpoints(data);
    drawLatencyChart(historyPoints);
  } catch (err) {
    $('hero-banner').dataset.state = 'outage';
    $('hero-title').textContent = 'Unable to Run Health Check';
    $('hero-sub').textContent = err instanceof Error ? err.message : 'Monitor endpoint unreachable.';
  } finally {
    isFetching = false;
    btn.disabled = false;
    countdown = REFRESH_INTERVAL_SEC;
    $('refresh-countdown').textContent = `Next check: ${countdown}s`;
  }
}

$('refresh-btn').addEventListener('click', () => {
  void fetchStatus();
});

window.addEventListener('resize', () => {
  if (lastHistory.length) drawLatencyChart(lastHistory);
});

setInterval(() => {
  if (isFetching) return;
  countdown -= 1;
  if (countdown <= 0) {
    void fetchStatus();
  } else {
    $('refresh-countdown').textContent = `Next check: ${countdown}s`;
  }
}, 1000);

void fetchStatus();
