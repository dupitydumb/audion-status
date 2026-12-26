import { notifyDiscordIfNeeded } from './_discord.js';
import { recordSnapshot, runStatusCheck } from './_probe.js';

export default async function handler(req, res) {
  const secret = (process.env.CRON_SECRET || '').trim();
  if (secret) {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${secret}`) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
  }

  try {
    const result = await runStatusCheck();
    const [saved, discord] = await Promise.all([
      recordSnapshot(result),
      notifyDiscordIfNeeded(result),
    ]);
    res.status(200).json({
      ok: true,
      overall: result.overall,
      checkedAt: result.checkedAt,
      savedToKv: saved,
      discord,
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
