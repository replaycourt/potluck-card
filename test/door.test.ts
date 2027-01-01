import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admit, household, through } from '../src/worker/door.ts';

test('the door counts who comes in, and asking alone counts nothing', () => {
  let hits: number[] = []; const come = (now: number, take?: boolean) => { const r = admit(hits, now, 2, 100, take); hits = r.hits; return r.ok; };
  assert.deepEqual([come(0, false), come(0), come(1, false), come(10, true), come(20, false), come(20), hits], [true, true, true, true, false, false, [0, 10]]);
  assert.deepEqual([come(100, false), come(100), come(101), come(111)], [true, true, false, true], 'who came long ago counts no more');
});

test('one connection is one visitor, also with the many addresses of IPv6', () => {
  const home = household('2001:0db8:00aa:0001:1:2:3:4'); assert.equal(home, '2001:db8:aa:1'); for (const same of ['2001:db8:aa:1::1', '2001:DB8:AA:1:ffff:ffff:ffff:ffff', '2001:db8:aa:1::']) assert.equal(household(same), home, same);
  for (const other of ['2001:db8:aa:2::1', '2001:db8::1', '::1', '203.0.113.7', '::ffff:203.0.113.7', 'local']) assert.notEqual(household(other), home, other); assert.equal(household('2001:db8::1'), '2001:db8:0:0'); assert.equal(household('203.0.113.7'), '203.0.113.7'); assert.notEqual(household('::ffff:203.0.113.7'), household('::ffff:203.0.113.8'));
});

test('who is refused at the door for everybody has used up no place at the own one', async () => {
  const left = { own: 2, all: 1 }, asked: string[] = [], door = (name: 'own' | 'all') => async (take: boolean) => { asked.push(`${name} ${take}`); if (left[name] < 1) return false; if (take) left[name]--; return true; }, go = (take: boolean) => through(take, door('own'), door('all'));
  assert.deepEqual([await go(false), left, asked.splice(0)], ['in', { own: 2, all: 1 }, ['own false', 'all false']], 'asking alone takes nothing, and asks each door once'); assert.deepEqual([await go(true), left], ['in', { own: 1, all: 0 }]); assert.deepEqual([await go(true), left], ['all', { own: 1, all: 0 }]);
  left.own = 0; left.all = 5; asked.length = 0; assert.deepEqual([await go(true), left, asked], ['own', { own: 0, all: 5 }, ['own false']], 'the door for everybody is left in peace');
  let free = 1; assert.equal(await through(true, async () => true, async (take) => (take ? free-- > 1 : true)), 'all', 'somebody else was quicker');
});

test('several places are taken all at once, or none of them', () => {
  assert.deepEqual(admit([1, 2], 10, 4, 100, true, 2), { ok: true, hits: [1, 2, 10, 10] }); assert.deepEqual(admit([1, 2, 3], 10, 4, 100, true, 2), { ok: false, hits: [1, 2, 3] }, 'one is free, and stays free'); assert.equal(admit([1, 2, 3], 10, 4, 100, true).ok, true);
  assert.deepEqual(admit([1, 2], 10, 4, 100, false, 2), { ok: true, hits: [1, 2] }, 'only asked'); assert.equal(admit([1, 2, 3], 10, 4, 100, false, 2).ok, false);
});
