import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admit } from '../src/worker/door.ts';

test('the door counts who comes in, and asking alone counts nothing', () => {
  let hits: number[] = []; const come = (now: number, take?: boolean) => { const r = admit(hits, now, 2, 100, take); hits = r.hits; return r.ok; };
  assert.deepEqual([come(0, false), come(0), come(1, false), come(10, true), come(20, false), come(20), hits], [true, true, true, true, false, false, [0, 10]]);
  assert.deepEqual([come(100, false), come(100), come(101), come(111)], [true, true, false, true], 'who came long ago counts no more');
});
