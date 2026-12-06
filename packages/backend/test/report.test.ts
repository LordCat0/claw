import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { clerkClient } from '@clerk/express';
import './env.ts';
import app from '../src/app.ts';
import { env } from '../src/config.ts';
import database from '../src/services/database.ts';

test('reports the signed-in account and requires delivery', async context => {
  const { mock } = context;
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const clerkHost = 'clerk.claw.test';
  process.env.CLERK_PUBLISHABLE_KEY = `pk_live_${Buffer.from(`${clerkHost}$`).toString('base64')}`;
  process.env.CLERK_JWT_KEY = publicKey.export({
    type: 'spki',
    format: 'pem'
  }).toString();
  process.env.CLERK_TELEMETRY_DISABLED = '1';

  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: `https://${clerkHost}`,
    sub: 'user_reporter',
    sid: 'sess_reporter',
    iat: now,
    nbf: now,
    exp: now + 60
  };
  const unsigned = [{
    alg: 'RS256',
    // Clerk uses this category to identify session tokens.
    cat: 'cl_B7d4PD111AAA',
    kid: 'test',
    typ: 'JWT'
  }, claims].map(value => Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  const signature = sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  const token = `${unsigned}.${signature}`;

  const request = fetch;
  await using server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const report = (name: string, reason: string, sessionToken = token) => request(
    `http://127.0.0.1:${port}/packages/${name}/report`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: sessionToken ? `Bearer ${sessionToken}` : ''
      },
      body: JSON.stringify({
        reason,
        details: '  Includes @everyone  ',
        userId: 'user_forged'
      })
    }
  );

  const originalWebhook = env.DISCORD_REPORT_WEBHOOK_URL;
  context.after(() => {
    env.DISCORD_REPORT_WEBHOOK_URL = originalWebhook;
  });

  const webhook = 'https://discord.com/api/webhooks/123/test';
  env.DISCORD_REPORT_WEBHOOK_URL = undefined;
  assert.equal((await report('claw-tools', 'Spam')).status, 503);
  env.DISCORD_REPORT_WEBHOOK_URL = webhook;

  mock.method(database, 'getOwnerId', async (name: string) =>
    name === 'claw-tools' ? 'owner' : undefined
  );
  const getReporter = mock.method(clerkClient.users, 'getUser', async (id: string) => ({
    id,
    username: 'reporter',
    fullName: 'Test Reporter',
    imageUrl: '',
    createdAt: 0
  }));
  const deliver = mock.method(globalThis, 'fetch', async (_url: URL, _init: RequestInit) =>
    new Response(null, { status: 200 })
  );

  assert.equal((await report('claw-tools', 'Spam', '')).status, 401);
  assert.equal((await report('claw-tools', 'Invalid reason')).status, 400);
  assert.equal((await report('missing', 'Spam')).status, 404);
  assert.equal(deliver.mock.callCount(), 0);

  assert.equal((await report('claw-tools', 'Spam')).status, 204);
  assert.deepEqual(getReporter.mock.calls.map(call => call.arguments), [['user_reporter']]);
  assert.equal(deliver.mock.callCount(), 1);
  const [url, init] = deliver.mock.calls[0].arguments;
  assert.equal(url.href, `${webhook}?wait=true`);
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(init.body as string), {
    content: 'Package report for `claw-tools`\nReported by: reporter (`user_reporter`)\n'
      + 'Reason: Spam\n\nIncludes @everyone',
    allowed_mentions: { parse: [] }
  });

  deliver.mock.mockImplementationOnce(async () => new Response(null, { status: 429 }));
  assert.equal((await report('claw-tools', 'Spam')).status, 502);
});
