import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Line } from '../src/worker/line.ts';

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
