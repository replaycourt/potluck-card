// Starts the real worker locally (stand-in for the card service, nothing on chain) and talks to it.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { unstable_startWorker } from 'wrangler';
import type { TripView } from '../../src/core/protocol.ts';

const SECRET = 'only-for-this-test';
process.env.WRANGLER_SEND_METRICS = 'false';
mkdirSync('.tmp', { recursive: true });
const dir = mkdtempSync(resolve('.tmp/worker-test-'));
/** What was asked of Stripe, answered here: nothing of this test leaves the machine. */
const asked: { path: string; method: string; name: string | null; body: Record<string, string> }[] = [];
async function outside(request: { url: string; method: string; headers: { get(name: string): string | null }; text(): Promise<string> }) {
  const url = new URL(request.url); if (url.hostname !== 'api.stripe.com') return new Response('{}', { status: 502 });
  const body = Object.fromEntries(new URLSearchParams(await request.text())), path = url.pathname.replace('/v1/', ''), name = request.headers.get('idempotency-key'); asked.push({ path, method: request.method, name, body });
  return Response.json(path === 'payment_intents' ? { id: `pi_${asked.length}`, status: 'succeeded', livemode: false, currency: 'usd', amount_received: Number(body.amount), metadata: { ref: body['metadata[ref]'] } } : { status: 'succeeded', amount: Number(body.amount), currency: 'usd' });
}
let worker: Awaited<ReturnType<typeof unstable_startWorker>>;
let base = '';

before(async () => {
  worker = await unstable_startWorker({
    config: 'wrangler.jsonc',
    envFiles: [], // a developer's real keys never get into the test
    bindings: { VIBED_WEBHOOK_SECRET: { type: 'plain_text', value: SECRET }, STRIPE_TEST_SECRET_KEY: { type: 'plain_text', value: 'sk_test_only_for_this_test' } },
    dev: { server: { hostname: '127.0.0.1', port: 0 }, persist: join(dir, 'state'), inspector: false, logLevel: 'error', watch: false, liveReload: false, outboundService: outside as never },
  });
  await worker.ready;
  base = (await worker.url).origin;
});
after(async () => {
  await worker.dispose();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
};
const newTrip = async (more: object = {}): Promise<{ code: string; key: string }> => (await call('POST', '/api/trips', { name: 'Class trip', ...more }, { 'cf-connecting-ip': `10.0.0.${++visitors}` })).json;
let visitors = 0;
/** Joins and acts as one person of a trip. */
const person = async (code: string, name: string, key?: string) => {
  const joined = (await call('POST', `/api/trips/${code}/join`, { name, key })).json;
  return { ...joined, joined, act: (action: unknown) => call('POST', `/api/trips/${code}/act`, action, { authorization: `Bearer ${joined.token}` }) };
};
const until = async (code: string, ok: (v: TripView) => boolean) => { let v: any; for (let i = 0; i < 200; i++) { v = (await call('GET', `/api/trips/${code}`)).json; if (ok(v)) return v as TripView; await new Promise((r) => setTimeout(r, 50)); } throw new Error(JSON.stringify(v)); };
const hook = (event: unknown, secret = SECRET) => { const raw = JSON.stringify(event); return call('POST', '/api/vibed/webhook', raw, { 'x-vibed-signature': createHmac('sha256', secret).update(raw).digest('hex') }); };

test('says what it is connected to', async () => {
  assert.deepEqual((await call('GET', '/api/status')).json, { engine: 'local', chain: 'off', bank: 'test' });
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

test('nobody who only pays in can do what a companion does, however they ask', async () => {
  const { code, key } = await newTrip({ demo: true });
  const [teacher, parent] = [await person(code, 'Teacher', key), await person(code, 'Parent')];
  await parent.act({ do: 'pay', cents: 20000 });
  await until(code, (v) => v.pot === 20000);
  assert.equal((await teacher.act({ do: 'take' })).status, 200);
  assert.equal((await teacher.act({ do: 'load', cents: 5000 })).status, 200);
  const before = await until(code, (v) => v.cards[0]?.balance === 5000 && v.receipts.every((r) => r.state !== 'sending')), card = before.cards[0].id;
  const actions = [{ do: 'take' }, { do: 'load', cents: 5000 }, { do: 'shop', merchant: 'Bar', cents: 500 }, { do: 'freeze', card, on: true }, { do: 'freeze', card, on: false }, { do: 'lose', card }, { do: 'settle' }, { do: 'seed', families: 3, cents: 1000 }, { do: 'nonsense' }, {}];
  for (const [i, extra] of [{}, { goes: true, key: 'x', member: teacher.member }, { member: teacher.member, everyonePays: true }].entries()) {
    const other = await person(code, `Parent ${i}`);
    for (const a of actions) {
      const r = await other.act({ ...a, ...extra });
      assert.deepEqual([r.status, r.json.error?.code], [403, 'NOT_COMPANION'], JSON.stringify(a));
    }
  }
  for (const a of actions) {
    assert.equal((await call('POST', `/api/trips/${code}/act`, a, { authorization: `Bearer ${key}` })).json.error.code, 'NO_MEMBER', 'the key itself is nobody');
  }
  // Nor does one become a companion by saying so.
  for (const claim of [{ goes: true }, { key: '' }, { key: 'nope' }, { key: { $ne: null } }, { key: true }]) {
    const r = (await call('POST', `/api/trips/${code}/join`, { name: 'Mallory', ...claim })).json;
    assert.ok(r.error?.code === 'BAD_KEY' || r.goes === false, JSON.stringify(r));
  }
  const { members: _, ...after } = (await call('GET', `/api/trips/${code}`)).json, { members: __, ...same } = before;
  assert.deepEqual(after, same);
  assert.equal((await teacher.act({ do: 'shop', merchant: 'Bar', cents: 5000 })).status, 200);
});

test('a payer never gets to see the key: not when joining, not in the view, not live, not in an error', async () => {
  const { code, key } = await newTrip(), path = `/api/trips/${code}`;
  assert.match(key, /^[0-9a-f]{48}$/);
  const heard: string[] = [];
  const ws = new WebSocket(`${base.replace('http', 'ws')}${path}/live`);
  await new Promise<void>((r) => { ws.onmessage = (m) => { heard.push(String(m.data)); r(); }; });
  const parent = await person(code, 'Parent'), teacher = await person(code, 'Teacher', key);
  assert.deepEqual([parent.goes, 'key' in parent, teacher.goes, teacher.key], [false, false, true, key]);
  heard.push(JSON.stringify(parent.joined), JSON.stringify(await call('GET', path)), JSON.stringify(await call('GET', '/api/status')));
  for (const a of [{ do: 'pay', cents: 20000 }, { do: 'pay', cents: 1 }, { do: 'take' }, { do: 'settle' }, null]) heard.push(JSON.stringify(await parent.act(a)));
  await until(code, (v) => v.pot === 20000);
  await teacher.act({ do: 'take' }); await teacher.act({ do: 'load', cents: 1000 });
  await until(code, (v) => v.cards[0]?.balance === 1000);
  await teacher.act({ do: 'settle' });
  for (const wrong of [key.slice(1), `${key}0`]) heard.push(JSON.stringify(await call('POST', `${path}/join`, { name: 'X', key: wrong })));
  heard.push(JSON.stringify(await call('POST', `${path}/join`, { name: 'X' })), JSON.stringify(await until(code, (v) => v.settled)));
  for (let i = 0; i < 40 && !heard.some((x) => x.includes('"settled":true,')); i++) await new Promise((r) => setTimeout(r, 50));
  ws.close();
  assert.ok(heard.length > 18 && heard.some((x) => x.includes('BAD_KEY')));
  for (const secret of [key, teacher.token]) assert.ok(heard.every((x) => !x.includes(secret)));
});

test('where everyone pays, nobody needs the key', async () => {
  const { code } = await newTrip({ everyonePays: true }), mia = await person(code, 'Mia');
  await mia.act({ do: 'pay', cents: 10000 });
  await until(code, (v) => v.pot === 10000);
  assert.equal((await mia.act({ do: 'take' })).status, 200);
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
  const trip = await newTrip();
  assert.equal((await call('GET', `/api/trips/${trip.code}/live`)).status, 426);
});

test('paying in by bank card: once at the payment service, into the pot, and back onto the card', async () => {
  const { code, key } = await newTrip(), teacher = await person(code, 'Ms Adler', key), kim = await person(code, 'Kim'); assert.equal((await call('GET', `/api/trips/${code}`)).json.bank, true);
  assert.equal((await kim.act({ do: 'pay', cents: 15000, by: 'card' })).status, 200); const v = await until(code, (x) => x.pot === 15000); assert.deepEqual(v.receipts.map((r) => [r.kind, r.by, r.cents]), [['pay', 'card', 15000]]);
  assert.deepEqual(asked.map((a) => [a.method, a.path, a.body.amount, a.body.payment_method]), [['POST', 'payment_intents', '15000', 'pm_card_visa']]); assert.ok(!JSON.stringify(asked).includes(code), 'the code of the trip goes nowhere');
  assert.equal((await teacher.act({ do: 'settle' })).status, 200); await until(code, (x) => x.settled && !x.settling); assert.deepEqual([asked.length, asked[1].path, asked[1].body.amount, asked[1].name], [2, 'refunds', '15000', `${asked[0].name}-back`]);
});

test('payments by bank card: so many a day for the trips of one connection, whatever addresses it has, and others can still pay', async () => {
  const start = async (ip: string) => (await call('POST', '/api/trips', { name: 'Zoo' }, { 'cf-connecting-ip': ip })).json.code as string, before = asked.length;
  /** So many people join one trip, and each of them pays one dollar by card. */
  const pay = async (code: string, n: number) => { const all = await Promise.all(Array.from({ length: n }, (_, i) => person(code, `P${i}`))); await Promise.all(all.map((p) => p.act({ do: 'pay', cents: 100, by: 'card' }))); return until(code, (v) => v.receipts.length === n && v.receipts.every((r) => r.state !== 'sending')); };
  const trips = await Promise.all(Array.from({ length: 5 }, (_, i) => start(`2001:db8:7:7::${i + 1}`))), full = await Promise.all(trips.slice(0, 4).map((code) => pay(code, 10))); assert.ok(full.every((v) => v.pot === 1000)); assert.equal(asked.length - before, 40);
  const late = await person(trips[4], 'Kim'), v = (await call('GET', `/api/trips/${trips[4]}`)).json; assert.equal(v.bank, false, 'it is not offered any more'); assert.equal((await late.act({ do: 'pay', cents: 100, by: 'card' })).json.error?.code, 'NO_BANK'); assert.equal((await late.act({ do: 'pay', cents: 100 })).status, 200, 'without a card it goes on');
  assert.equal((await pay(await start('2001:db8:7:8::1'), 1)).pot, 100); assert.equal(asked.length - before, 41);
});

test('one visitor cannot use up the demo for everyone', async () => {
  const codes: number[] = [];
  for (let i = 0; i < 42; i++) codes.push((await call('POST', '/api/trips', {}, { 'cf-connecting-ip': '10.9.9.9' })).status);
  assert.deepEqual(codes, [...Array(40).fill(200), 429, 429]);
  assert.match((await call('POST', '/api/trips', {}, { 'cf-connecting-ip': '10.9.9.9' })).json.error.message, /started from here in the last hour/);
  assert.equal((await call('POST', '/api/trips', {}, { 'cf-connecting-ip': '10.9.9.8' })).status, 200);
  // Everybody together: ninety in ten minutes, and whoever comes then hears another reason. The last test, the door stays shut after it.
  let more = 0, last; do last = await call('POST', '/api/trips', {}, { 'cf-connecting-ip': `10.8.0.${++more}` }); while (last.status === 200 && more < 100);
  assert.equal(last.status, 429); assert.match(last.json.error.message, /starting right now/); assert.ok(more > 10 && more <= 50, String(more));
});
