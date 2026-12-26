# Audion Independent Status Page (Vercel)

A zero-dependency, independently hosted uptime and status monitor for `audion-vps` designed for Vercel. Because all health probes run server-side inside Vercel Serverless Functions (`/api/check`), the page avoids CORS issues and stays online even if your VPS is completely unreachable.

## What It Monitors
- **Core API & Sync Server** (`GET /status?format=json`) — edge-to-origin latency, server version, continuous uptime
- **PostgreSQL Database** (`SELECT 1` status & latency reported by `/status`)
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

### Option B: GitHub → Vercel Dashboard
1. Push this folder to a new GitHub repository (e.g. `audion-status`).
2. Import it in Vercel (`Add New → Project`), leave **Framework Preset** as `Other`, and click **Deploy**.
3. Set Environment Variables in **Project Settings → Environment Variables**:
   - `AUDION_API_URL` = `https://api.audionplayer.com`
   - `AUDION_WEB_URL` = `https://www.audionplayer.com`

## Optional: 24/7 Persistent Uptime History (Upstash Redis)
Out of the box, the page works immediately with live server-side probes and browser-session history. To record 24/7 uptime bars every 5 minutes even when nobody is viewing the page:
1. Add the free **Upstash Redis** integration in Vercel Marketplace (this sets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`).
2. Optionally set `CRON_SECRET` in Vercel Environment Variables.
3. `vercel.json` already configures a 5-minute cron hitting `/api/cron` to store rolling 90-point history.
