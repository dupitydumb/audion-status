# Audion Independent Status Page (Vercel)

An independently hosted uptime and status monitor for `audion-vps` designed for Vercel. Because all health probes run server-side inside Vercel Serverless Functions (`/api/check`), the page avoids CORS issues and stays online even if your VPS is completely unreachable.

## What It Monitors
- **Core API & Sync Server** (`GET /status?format=json`): edge-to-origin latency, server version, continuous uptime
- **PostgreSQL Database**: `SELECT 1` status & latency reported by `/status`
- **Billing & Subscriptions** (`GET /polar/plans`)
- **Funding & Public Metrics** (`GET /funding/status`)
- **Plugin Registry & Telemetry** (`GET /telemetry/plugin/stats`)
- **Audion Web Portal** (`https://www.audionplayer.com`)

## Deploy to Vercel (2 Options)

### Option A: Vercel CLI
```powershell
npm i -g vercel
vercel
vercel --prod
```

### Option B: GitHub -> Vercel Dashboard
1. Push this folder to a GitHub repository (for example, `audion-status`).
2. Import it in Vercel (`Add New -> Project`), leave **Framework Preset** as `Other`, and click **Deploy**.
3. Set Environment Variables in **Project Settings -> Environment Variables**:
   - `AUDION_API_URL` = `https://api.audionplayer.com`
   - `AUDION_WEB_URL` = `https://www.audionplayer.com`

## Optional: Discord Outage & Recovery Alerts
Both `/api/check` and `/api/cron` send a Discord embed only after a monitored service stays in `outage` for at least **3 minutes** (180 seconds by default), filtering out brief blips or temporary rate limits. When all previously alerted services return to `operational`, a green recovery embed is sent. Alerts are deduplicated and tracked across checks using Redis when configured (recommended for reliable 3-minute tracking across serverless cold starts), with an in-memory per-instance fallback.

Set these in **Project Settings -> Environment Variables**:
- `DISCORD_WEBHOOK_URL`: Discord channel webhook URL (`https://discord.com/api/webhooks/...`).
- `DISCORD_MIN_OUTAGE_SEC` *(optional)*: Minimum continuous outage duration in seconds before alerting (defaults to `180`).
- `DISCORD_STATUS_PAGE_URL` *(optional)*: Link attached to the Discord embed title.
- `DISCORD_MENTION` *(optional)*: User or role mention prepended to outage alerts (for example, `<@&1234567890>`).
- `DISCORD_ALERT_ON_DEGRADED` *(optional)*: Set to `true` to alert on slow/degraded states as well as outages (defaults to `false`).

## Optional: 24/7 Background Checks & Persistent History
Out of the box, the page works immediately with live server-side probes and browser-session history. To record 24/7 uptime bars and trigger Discord alerts even when nobody has the page open:
1. Add a Redis integration in Vercel Marketplace — either **Redis** (sets `REDIS_URL`) or **Upstash Redis** (sets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`).
2. Optionally set `CRON_SECRET` in Vercel Environment Variables.
3. Schedule an external cron (such as cron-job.org or GitHub Actions) every 5 minutes to `GET https://<your-domain>/api/cron` with header `Authorization: Bearer <CRON_SECRET>`.
