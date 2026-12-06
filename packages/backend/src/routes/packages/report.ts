import { clerkMiddleware, clerkClient, getAuth } from '@clerk/express';
import { json, Router } from 'express';
import { env } from '../../config.ts';
import database from '../../services/database.ts';
import { packageName, packageReport } from '../../validation.ts';

const router = Router();

router.post('/:name/report', clerkMiddleware(), json({ limit: '8kb' }), async (req, res) => {
  const { isAuthenticated, userId } = getAuth(req);

  if (!isAuthenticated || !userId) {
    res.set('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const name = packageName.parse(req.params.name);
  const { reason, details } = packageReport.parse(req.body);

  if (!env.DISCORD_REPORT_WEBHOOK_URL) {
    res.status(503).json({ error: 'Package reporting is unavailable' });
    return;
  }

  if (await database.getOwnerId(name) === undefined) {
    res.status(404).json({ error: 'Package not found' });
    return;
  }

  const { username, fullName } = await clerkClient.users.getUser(userId);

  const webhook = new URL(env.DISCORD_REPORT_WEBHOOK_URL);
  webhook.searchParams.set('wait', 'true');
  const summary = [
    `Package report for \`${name}\``,
    `Reported by: ${username ?? fullName} (\`${userId}\`)`,
    `Reason: ${reason}`
  ].join('\n');

  try {
    const response = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        content: details ? `${summary}\n\n${details}` : summary,
        allowed_mentions: { parse: [] }
      }),
      signal: AbortSignal.timeout(5000)
    });
    await response.body?.cancel();

    if (response.ok) {
      res.status(204).end();
      return;
    }

    console.warn(`Package report webhook returned HTTP ${response.status}`);
  } catch {
    console.warn('Could not reach the package report webhook');
  }

  res.status(502).json({ error: 'Could not send package report' });
});

export default router;
