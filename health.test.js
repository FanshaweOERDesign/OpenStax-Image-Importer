import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import { createHealthHandler } from './health.js';

async function withServer(handler, callback) {
  const app = express();
  app.get('/health', handler);
  const server = app.listen(0, '::');
  await once(server, 'listening');
  try {
    await callback(`http://[::1]:${server.address().port}/health`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

test('health endpoint authenticates, logs correlation IDs, and reports failures safely', async () => {
  const originalSecret = process.env.TARGET_HEALTH_SECRET;
  const originalLog = console.log;
  const logs = [];
  let checks = 0;
  let fail = false;
  console.log = line => logs.push(JSON.parse(line));
  process.env.TARGET_HEALTH_SECRET = 'test-secret';
  try {
    const handler = createHealthHandler('.', {
      check: async () => {
        checks++;
        if (fail) throw new Error('sensitive diagnostic');
      },
    });
    await withServer(handler, async url => {
      let response = await fetch(url, { headers: { 'x-request-id': 'unauthorized' } });
      assert.equal(response.status, 401);
      assert.equal(checks, 0);

      response = await fetch(url, {
        headers: { 'x-health-secret': 'test-secret', 'x-request-id': 'healthy-id' },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.deepEqual(await response.json(), { ok: true });

      fail = true;
      response = await fetch(url, {
        headers: { 'x-health-secret': 'test-secret', 'x-request-id': 'failed-id' },
      });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { ok: false });
      assert.equal(checks, 2);

      delete process.env.TARGET_HEALTH_SECRET;
      response = await fetch(url, { headers: { 'x-health-secret': 'test-secret' } });
      assert.equal(response.status, 503);
      assert.equal(checks, 2);
    });
    assert.deepEqual(logs.map(entry => entry.requestId), ['unauthorized', 'healthy-id', 'failed-id', '']);
    assert.ok(!JSON.stringify(logs).includes('test-secret'));
    assert.ok(!JSON.stringify(logs).includes('sensitive diagnostic'));
  } finally {
    console.log = originalLog;
    if (originalSecret === undefined) delete process.env.TARGET_HEALTH_SECRET;
    else process.env.TARGET_HEALTH_SECRET = originalSecret;
  }
});

test('concurrent checks share a bounded operation that is aborted on timeout', async () => {
  const originalSecret = process.env.TARGET_HEALTH_SECRET;
  process.env.TARGET_HEALTH_SECRET = 'test-secret';
  let checks = 0;
  let aborted = false;
  let finish;
  try {
    const handler = createHealthHandler('.', {
      timeoutMs: 50,
      check: (_, signal) => {
        checks++;
        signal.addEventListener('abort', () => { aborted = true; });
        return new Promise(resolve => { finish = resolve; });
      },
    });
    await withServer(handler, async url => {
      const request = () => fetch(url, { headers: { 'x-health-secret': 'test-secret' } });
      const responses = await Promise.all([request(), request()]);
      assert.deepEqual(responses.map(response => response.status), [503, 503]);
      assert.equal(checks, 1);
      assert.equal(aborted, true);
      assert.equal((await request()).status, 503);
      assert.equal(checks, 1);
      finish();
    });
  } finally {
    if (originalSecret === undefined) delete process.env.TARGET_HEALTH_SECRET;
    else process.env.TARGET_HEALTH_SECRET = originalSecret;
  }
});
