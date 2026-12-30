import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasRoom, Line, passOn, tidyUp } from '../src/worker/line.ts';

const tick = () => new Promise<void>((r) => setImmediate(r));

test('one call at a time, in order, and a failing one does not stop the line', async () => {
  const line = new Line(() => 0);
  let running = 0, most = 0; const order: number[] = [];
  const all = await Promise.allSettled([0, 1, 2, 3].map((i) => line.run(async () => {
    most = Math.max(most, ++running); await tick(); await tick(); running--; order.push(i);
    if (i === 1) throw new Error('refused');
    return i;
  })));
  assert.equal(most, 1);
  assert.deepEqual(order, [0, 1, 2, 3]);
  assert.deepEqual(all.map((r) => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
});

test('who waited too long, or finds the line full, was never started', async () => {
  let now = 0, started = 0;
  const line = new Line(() => now, 1000, 2);
  const work = async () => { started++; await tick(); now += 1500; return 'done'; };
  assert.deepEqual(await Promise.all([line.run(work), line.run(work), line.run(work)]), ['done', null, null]);
  assert.equal(started, 1);
  assert.equal(await line.run(work), 'done', 'and the line goes on');
});

const ask = (body?: unknown) => new Request('https://vibed.cards/api/v1/x', { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer k', 'Idempotency-Key': 'i' }, body: body ? JSON.stringify(body) : undefined });

test('a call is passed on as it is, and the answer comes back with its waiting time', async () => {
  let seen: any;
  const out = (async (url: string, init: RequestInit) => { seen = { url, method: init.method, body: init.body, key: new Headers(init.headers).get('Idempotency-Key') }; return new Response('{"error":{}}', { status: 503, headers: { 'Retry-After': '7', 'Set-Cookie': 'no' } }); }) as unknown as typeof fetch;
  const r = await passOn(new Line(() => 0), ask({ a: 1 }), out);
  assert.deepEqual(seen, { url: 'https://vibed.cards/api/v1/x', method: 'POST', body: '{"a":1}', key: 'i' });
  assert.deepEqual([r.status, r.headers.get('Retry-After'), r.headers.get('Set-Cookie'), await r.text()], [503, '7', null, '{"error":{}}']);
});

test('a call without an answer is given up, a full line says so without sending', async () => {
  const silent = ((_: string, init: RequestInit) => new Promise((_ok, no) => { init.signal!.addEventListener('abort', () => no(init.signal!.reason)); })) as unknown as typeof fetch;
  const line = new Line(() => 0, 1000, 1);
  const alive = setTimeout(() => {}, 2000); // the time limit alone does not keep node running
  const first = passOn(line, ask(), silent, 60);
  const second = await passOn(line, ask(), silent, 60); // comes while the first still waits for its start
  assert.equal(second.status, 503);
  assert.equal((await second.json() as any).error.code, 'LINE_FULL');
  await assert.rejects(first);
  clearTimeout(alive);
});

test('a full sandbox is noticed, and cleared only when it is worth it', async () => {
  const service = (open: number) => ({ resets: 0, openCards: async () => { if (open < 0) throw new Error('down'); return open; }, async reset() { this.resets++; } });
  assert.deepEqual(await Promise.all([0, 47, 48, 50, -1].map((n) => hasRoom(service(n)))), [true, true, false, false, true]);
  for (const [open, resets] of [[5, 0], [20, 1], [50, 1]]) { const s = service(open); assert.equal(await tidyUp(s), resets === 1); assert.equal(s.resets, resets); }
});
