import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BACK, BUS, COSTS, EACH, FAMILIES, HOTEL, REST, SPENT } from '../src/core/example.ts';
import { MAX_CARDS, MAX_MEMBERS, MAX_PAYMENTS } from '../src/core/ledger.ts';
import { de } from '../web/src/de.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pages = ['main', 'stage', 'phone', 'parts', 'api'].map((n) => read(`web/src/${n}.${n === 'api' ? 'ts' : 'tsx'}`)).join('\n');

/** Every text in a t(...) or stays(...) call, also both sides of a choice, and the labels of the phone's buttons. */
const used = () => {
  const found = new Set<string>();
  for (const call of pages.matchAll(/\b(?:t|stays)\(((?:[^()']|'[^']*')*)/g)) for (const s of call[1].split(', {')[0].matchAll(/'([^']+)'/g)) found.add(s[1]);
  for (const b of pages.matchAll(/button\('\w+', ([^{]*)\{ do:/g)) for (const s of b[1].matchAll(/'([A-Z][^']+)'/g)) found.add(s[1]);
  for (const m of pages.matchAll(/merchant: '([^']+)'/g)) found.add(m[1]);
  const story = pages.match(/const STORY = \[([\s\S]*?)\];/)![1];
  for (const s of story.matchAll(/'([^']+)'/g)) found.add(s[1]);
  return found;
};

test('every text of the page has a German one', () => {
  const missing = [...used()].filter((s) => /[A-Za-z]{2}/.test(s) && !(s in de) && !/^[a-z]+$/.test(s));
  assert.deepEqual(missing, []);
  assert.ok(used().size > 90);
});

test('everything the server says to a visitor has a German text', () => {
  const said = ['src/worker/engine.ts', 'src/core/ledger.ts'].map(read).join('\n')
    .replaceAll('${MAX_PURCHASES}', '100').replaceAll('${MAX_MEMBERS}', String(MAX_MEMBERS)).replaceAll('${MAX_CARDS}', String(MAX_CARDS)).replaceAll('${L.MAX_PAYMENTS}', String(MAX_PAYMENTS));
  const quiet = ['Unknown action.'];
  const texts = [...said.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').matchAll(/'([A-Z][^'\n]* [^'\n]*\.)'|`([A-Z][^`\n]* [^`\n]*\.)`/g)].map((m) => m[1] ?? m[2]); // every whole sentence
  assert.ok(new Set(texts).size > 35, String(new Set(texts).size));
  assert.deepEqual([...new Set(texts)].filter((s) => !(s in de) && !quiet.includes(s)), []);
});

test('German texts keep the same gaps, and none is left over', () => {
  const gaps = (s: string) => [...new Set([...s.matchAll(/\{\w+\}/g)].map((m) => m[0]))].sort();
  for (const [en, german] of Object.entries(de)) assert.deepEqual(gaps(german), gaps(en), en);
  const all = pages + read('src/worker/engine.ts') + read('src/core/ledger.ts') + read('src/worker/index.ts');
  const unused = Object.keys(de).filter((s) => !all.includes(s) && !/^(A trip has at most \d+ (people|cards)|At most \d+ payments|This demo stops at 100)/.test(s));
  assert.deepEqual(unused, []);
});

test('the numbers of the example come from the rules', () => {
  assert.deepEqual([FAMILIES, EACH, HOTEL.cents, BUS.cents], [24, 15000, 228000, 90000]);
  assert.deepEqual([REST, BACK, SPENT, COSTS], [28440, 1185, 13250, 565]);
  assert.equal(BACK + SPENT + COSTS, EACH, 'nothing stays on a card');
  // No amount is written into a text by hand.
  for (const s of Object.keys(de)) assert.ok(!/\$\d/.test(s) || /^(At most \$500|Chip in at least|Pick an amount)/.test(s), s);
});

test('the picture on the start page: everyone has paid in, all of it is in the pot, no card yet', () => {
  const picture = read('web/src/stage.tsx').match(/const PAID_IN[\s\S]*?\n\};/)![0];
  assert.match(picture, /pot: CAST\.length \* PUT, fees: 0/);
  assert.match(picture, /paid: PUT, left: PUT/);
  assert.match(picture, /card: \{ status: 'none', frozen: false, balance: 0, loading: 0 \}/);
});
