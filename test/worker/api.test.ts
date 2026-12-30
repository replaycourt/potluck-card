// Starts the real worker locally (stand-in for the card service, nothing on chain) and talks to it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PORT = 8795, base = `http://127.0.0.1:${PORT}`, SECRET = 'only-for-this-test';
mkdirSync('.tmp', { recursive: true });
const dir = mkdtempSync(resolve('.tmp/worker-test-'));
let server: ChildProcess;

before(async () => {
  // An own empty env file, so a developer's real keys never get into the test.
  const env: NodeJS.ProcessEnv = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false' };
  delete env.VIBED_TEST_KEY; delete env.POTLUCK_DEVNET_KEY;
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', join(dir, 'state'),
    '--var', `VIBED_WEBHOOK_SECRET:${SECRET}`, '--var', 'VIBED_TEST_KEY:', '--var', 'POTLUCK_DEVNET_KEY:'], { env, stdio: 'ignore' });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/api/status`, { signal: AbortSignal.timeout(500) })).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('the worker did not start');
});
after(async () => {
  const ended = new Promise((r) => server.once('exit', r));
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/t', '/f'], { stdio: 'ignore' }); else server.kill();
  await ended;
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};
const newTrip = async (ip = '10.0.0.1') => (await call('POST', '/api/trips', { name: 'Lisbon' }, { 'cf-connecting-ip': ip })).json;
const hook = (event: unknown, secret = SECRET) => { const raw = JSON.stringify(event); return call('POST', '/api/vibed/webhook', raw, { 'x-vibed-signature': createHmac('sha256', secret).update(raw).digest('hex') }); };

test('says what it is connected to', async () => {
  assert.deepEqual((await call('GET', '/api/status')).json, { engine: 'local', chain: 'off' });
});

test('only people with a token of this trip can act', async () => {
  const [a, b] = [await newTrip(), await newTrip()];
  const mia = (await call('POST', `/api/trips/${a.code}/join`, { name: 'Mia' })).json;
  const pay = { do: 'pay', cents: 5000 };
  assert.equal((await call('POST', `/api/trips/${a.code}/act`, pay)).status, 403);
  assert.equal((await call('POST', `/api/trips/${a.code}/act`, pay, { authorization: 'Bearer nope' })).status, 403);
  assert.equal((await call('POST', `/api/trips/${b.code}/act`, pay, { authorization: `Bearer ${mia.token}` })).status, 403, 'not on another trip');
  assert.equal((await call('POST', `/api/trips/${a.code}/act`, pay, { authorization: `Bearer ${mia.token}` })).status, 200);
  const view = (await call('GET', `/api/trips/${a.code}`)).json;
  assert.equal(view.members[0].name, 'Mia');
  assert.ok(!JSON.stringify(view).includes(mia.token));
});

test('every open phone hears of a change', async () => {
  const trip = await newTrip();
  const heard: any[] = [];
  const sockets = [0, 1].map(() => new WebSocket(`${base.replace('http', 'ws')}/api/trips/${trip.code}/live`));
  await Promise.all(sockets.map((ws, i) => new Promise<void>((r) => { ws.onmessage = (m) => { heard[i] = JSON.parse(String(m.data)); r(); }; })));
  await call('POST', `/api/trips/${trip.code}/join`, { name: 'Lou' });
  for (let i = 0; i < 40 && !heard.every((v) => v.members.length === 1); i++) await new Promise((r) => setTimeout(r, 50));
  sockets.forEach((ws) => ws.close());
  assert.ok(heard.length === 2 && heard.every((v) => v.members[0].name === 'Lou'));
});

test('webhooks need the right signature, and none of them can break anything', async () => {
  const trip = await newTrip();
  const event = { id: 'e', type: 'card.transaction', livemode: false, data: { client_ref: trip.code } };
  assert.equal((await hook(event, 'wrong')).status, 401);
  assert.equal((await call('POST', '/api/vibed/webhook', event)).status, 401);
  for (const e of [event, { ...event, livemode: true }, { ...event, data: { client_ref: 'AAAAAAAA' } }, { ...event, data: { client_ref: '../x' } }, { type: 'test.ping' }, 5, null]) assert.equal((await hook(e)).status, 200);
});

test('bad requests get an answer, not a crash', async () => {
  assert.equal((await call('GET', '/api/trips/AAAAAAAA')).status, 404);
  assert.equal((await call('GET', '/api/trips/short')).status, 404);
  assert.equal((await call('GET', '/api/nothing')).status, 404);
  assert.equal((await call('POST', '/api/trips', '{nope')).status, 400);
  assert.equal((await call('POST', '/api/trips', `{"name":"${'x'.repeat(5000)}"}`)).status, 400);
  assert.equal((await call('POST', '/api/trips', { limit: 5 })).status, 409);
  const trip = await newTrip();
  assert.equal((await call('GET', `/api/trips/${trip.code}/live`)).status, 426);
});

test('one visitor cannot use up the demo for everyone', async () => {
  const codes: number[] = [];
  for (let i = 0; i < 22; i++) codes.push((await call('POST', '/api/trips', {}, { 'cf-connecting-ip': '10.9.9.9' })).status);
  assert.deepEqual(codes, [...Array(20).fill(200), 429, 429]);
  assert.equal((await call('POST', '/api/trips', {}, { 'cf-connecting-ip': '10.9.9.8' })).status, 200);
});
