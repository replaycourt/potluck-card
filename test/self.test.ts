import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

interface Tab { second: boolean; kept: string; keptOther: string; next: string; otherLanguage: string }
/** What a tab with this address says: each has a world of its own, as in a browser. */
const tab = (search: string, hash = '') => new Promise<Tab>((done, failed) => new Worker(`
  const { parentPort, workerData: { search, hash, from } } = require('node:worker_threads');
  Object.assign(globalThis, { location: { search, hash, origin: 'https://potluck.test' }, document: { documentElement: {} }, localStorage: { getItem: () => null, setItem: () => {} } });
  import(from).then((s) => parentPort.postMessage({ second: s.second, kept: s.keptAs('ABCDEFGH'), keptOther: s.keptAs('HGFEDCBA'), next: s.secondSelf('ABCDEFGH'), otherLanguage: s.inOther() }));
`, { eval: true, workerData: { search, hash, from: new URL('../web/src/self.ts', import.meta.url).href } }).once('message', done).once('error', failed));

test('a second tab is somebody else, and neither overwrites who the other one is', async () => {
  const first = await tab('?lang=de'), second = await tab(first.next.slice(first.next.indexOf('?')));
  assert.deepEqual([first.next, first.second, second.second], ['/t/ABCDEFGH?lang=de&family', false, true]);
  assert.equal(first.kept, 'potluck:ABCDEFGH', 'as before: nobody is forgotten who joined earlier'); assert.equal(new Set([first.kept, second.kept, first.keptOther, second.keptOther]).size, 4);
});

test('in the other language it is still the same person, and what else stands in the address stays', async () => {
  const de = await tab('?lang=de&family', '#k=abc'), [search, hash] = de.otherLanguage.split('#'), q = new URLSearchParams(search); assert.deepEqual([q.get('lang'), q.has('family'), hash], ['en', true, 'k=abc']);
  assert.equal((await tab(search)).kept, de.kept); assert.equal((await tab('')).otherLanguage, '?lang=de'); assert.equal((await tab('?lang=en')).otherLanguage, '?lang=de', 'who is alone stays alone');
});
