import { notifyDiscordIfNeeded } from './_discord.js';
import { readHistory, runStatusCheck } from './_probe.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const [current, history] = await Promise.all([
      runStatusCheck(),
      readHistory(),
    ]);

    await notifyDiscordIfNeeded(current);

    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json({
      ...current,
      history,
    });
  } catch (err) {
    res.status(500).json({
      error: 'Status check failed',
      details: err instanceof Error ? err.message : String(err),
    });
  }
}
