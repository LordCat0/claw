import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import './env.ts';

test('rate-limits API requests', async context => {
  const railwayEnvironment = process.env.RAILWAY_ENVIRONMENT_NAME;
  process.env.RAILWAY_ENVIRONMENT_NAME = 'test';
  context.after(() => {
    if (railwayEnvironment === undefined) {
      delete process.env.RAILWAY_ENVIRONMENT_NAME;
    } else {
      process.env.RAILWAY_ENVIRONMENT_NAME = railwayEnvironment;
    }
  });

  const { default: app } = await import('../src/app.ts');
  await using server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  const request = (ip: string, path = '/oauth/config') => fetch(`http://127.0.0.1:${port}${path}`, {
    headers: { 'X-Real-IP': ip }
  });

  for (let i = 0; i < 300; i++) {
    const response = await request('192.0.2.1');
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  }

  const limited = await request('192.0.2.1', '/health');
  assert.equal(limited.status, 429);
  assert.ok(limited.headers.get('Retry-After'));
  assert.deepEqual(await limited.json(), { error: 'Too many requests, please try again later' });
  assert.equal((await request('192.0.2.2')).status, 200);
});
