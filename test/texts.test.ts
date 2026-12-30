import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BACK, COSTS, DINNER, EACH_OF_FOUR, PUT } from '../src/core/example.ts';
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
    .replaceAll('${MAX_PURCHASES}', '100').replaceAll('${MAX_MEMBERS}', '12');
  const quiet = ['Unknown action.', 'That purchase does not exist.', 'The card can carry between $10 and $500.', 'Pick an amount between $0.50 and $1,000.'];
  const texts = [...said.matchAll(/(?:RuleError|no)\('[A-Z_]+', ['`]([^'`]+)['`]\)|notice = [^;]*?'([^']+)'(?: : '([^']+)')?/g)].flatMap((m) => m.slice(1).filter((s) => /^[A-Z]/.test(s ?? '')));
  assert.ok(texts.length > 20);
  assert.deepEqual([...new Set(texts)].filter((s) => !(s in de) && !quiet.includes(s)), []);
});

test('German texts keep the same gaps, and none is left over', () => {
  const gaps = (s: string) => [...new Set([...s.matchAll(/\{\w+\}/g)].map((m) => m[0]))].sort();
  for (const [en, german] of Object.entries(de)) assert.deepEqual(gaps(german), gaps(en), en);
  const all = pages + read('src/worker/engine.ts') + read('src/core/ledger.ts') + read('src/worker/index.ts');
  const unused = Object.keys(de).filter((s) => !all.includes(s) && !/12 people|100 purchases/.test(s));
  assert.deepEqual(unused, []);
});

test('the numbers of the example come from the rules', () => {
  assert.equal(COSTS, 2190);
  assert.deepEqual(BACK, [7953, 7953, 7952, 7952]);
  assert.equal(BACK.reduce((a, b) => a + b, 0) + COSTS + DINNER.cents, 4 * PUT, 'nothing stays on the card');
  assert.equal(EACH_OF_FOUR, 683);
  // No amount is written into a text by hand.
  for (const s of Object.keys(de)) assert.ok(!/\$\d/.test(s) || /^(At most \$500|Chip in at least)/.test(s), s);
});

test('the picture on the start page: everyone has paid in, all of it is in the pot, no card yet', () => {
  const picture = read('web/src/stage.tsx').match(/const PAID_IN[\s\S]*?\n\};/)![0];
  assert.match(picture, /pot: CAST\.length \* PUT, fees: 0/);
  assert.match(picture, /paid: PUT, left: PUT/);
  assert.match(picture, /card: \{ status: 'none', frozen: false, balance: 0, loading: 0 \}/);
});
