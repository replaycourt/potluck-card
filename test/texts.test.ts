import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addedForCard, addedForTransfer, BACK, BUS, CARD_FEE, COSTS, EACH, FAMILIES, HOTEL, ONE_CARD_COSTS, REST, SPENT, WHOLE_COSTS, WORDS } from '../src/core/example.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT, loadCost, loadFee, MAX_CARDS, MAX_MEMBERS, MAX_PAYMENTS, mostToLoad } from '../src/core/ledger.ts';
import { readAmount } from '../web/src/amount.ts';
import { de } from '../web/src/de.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const pages = ['main.tsx', 'stage.tsx', 'phone.tsx', 'parts.tsx', 'card.tsx', 'site.tsx', 'transfer.tsx', 'home.tsx', 'uses.tsx', 'why.tsx', 'money.tsx', 'real.tsx', 'check.tsx', 'api.ts', 'i18n.ts'].map((n) => read(`web/src/${n}`)).join('\n');

/** Every text in the first argument of a t(...) call, also both sides of a choice. What is only compared with is none. */
function used(source = pages): Set<string> {
  const found = new Set<string>();
  for (const call of source.matchAll(/(?<![\w.])t\(/g)) {
    let i = call.index + 2, depth = 0, compared = false;
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === "'") { const end = source.indexOf("'", i + 1); if (!compared) found.add(source.slice(i + 1, end)); i = end; compared = false; }
      else if (c === '`') { const end = source.indexOf('`', i + 1); found.add(source.slice(i + 1, end).replace('${MAX_CARDS}', String(MAX_CARDS)).replace('${MAX_MEMBERS}', String(MAX_MEMBERS))); i = end; compared = false; }
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { if (!depth--) break; }
      else if (c === ',' && !depth) break;
      else if (/^[!=]== '/.test(source.slice(i, i + 5))) { compared = true; i += 3; }
    }
  }
  return found;
}
/** Every whole sentence of the server, with the numbers of the rules in it. */
const server = () => {
  const said = ['src/worker/engine.ts', 'src/core/ledger.ts'].map(read).join('\n')
    .replaceAll('${MAX_PURCHASES}', '100').replaceAll('${MAX_MEMBERS}', String(MAX_MEMBERS)).replaceAll('${MAX_CARDS}', String(MAX_CARDS)).replaceAll('${L.MAX_PAYMENTS}', String(MAX_PAYMENTS));
  const door = [...read('src/worker/index.ts').matchAll(/fail\((?:404, 'NO_TRIP'|429, 'BUSY'|502, 'CARD_SERVICE'), '([^']+)'/g)].map((m) => m[1]);
  return new Set([...said.replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, '').matchAll(/'([A-Z][^'\n]* [^'\n]*\.)'|`([A-Z][^`\n]* [^`\n]*\.)`/g)].map((m) => m[1] ?? m[2]).concat(door));
};

test('every text of the page has a German one', () => {
  assert.deepEqual([...used()].filter((s) => !(s in de)), []);
  assert.deepEqual(WORDS.filter((s) => !(s in de)), []);
  assert.ok(used().size > 250, String(used().size));
  assert.deepEqual([...used("t(a === 'x' || b === 1 ? 'One, {n}' : f('Two'), { n: t('Three') }) at('no') t(`At most ${MAX_CARDS} cards.`)")], ['One, {n}', 'Two', 'Three', `At most ${MAX_CARDS} cards.`], 'the search itself');
});

test('everything the server says to a visitor has a German text', () => {
  assert.ok(server().size > 35, String(server().size));
  assert.deepEqual([...server()].filter((s) => !(s in de) && s !== 'Unknown action.'), []);
});

test('German texts keep the same gaps, and none is left over', () => {
  const gaps = (s: string) => [...new Set([...s.matchAll(/\{\w+\}/g)].map((m) => m[0]))].sort();
  for (const [en, german] of Object.entries(de)) assert.deepEqual(gaps(german), gaps(en), en);
  const known = new Set([...used(), ...server(), ...WORDS]);
  assert.deepEqual(Object.keys(de).filter((s) => !known.has(s)), []);
});

test('the numbers of the example come from the rules', () => {
  assert.deepEqual([FAMILIES, EACH, HOTEL.cents, BUS.cents], [24, 15000, 228000, 90000]);
  assert.deepEqual([REST, BACK, SPENT, COSTS], [28440, 1185, 13250, 565]);
  assert.equal(BACK + SPENT + COSTS, EACH, 'nothing stays on a card'); assert.equal(WHOLE_COSTS, 2 * CARD_PRICE + loadFee(HOTEL.cents) + loadFee(BUS.cents)); assert.equal(WHOLE_COSTS, FAMILIES * COSTS); assert.equal(ONE_CARD_COSTS, 481);
  const charged = EACH + addedForCard(EACH), arrives = charged - Math.round((charged * CARD_FEE.percent) / 100) - CARD_FEE.fixed; assert.equal(addedForCard(EACH), 479); assert.equal(arrives, EACH, 'the whole part arrives'); assert.deepEqual([addedForTransfer(EACH), addedForTransfer(400_000)], [76, 500]);
  // No amount is written into a text by hand.
  for (const s of Object.keys(de)) assert.ok(!/\$\d/.test(s) || /^(At most \$500|Chip in at least|Pick an amount)/.test(s), s);
});

test('amounts are read as people type them, in both languages', () => {
  for (const [text, cents] of [['186', 18600], ['186.50', 18650], ['186,5', 18650], ['1.250', 125000], ['1,250.00', 125000], ['1.250,75 $', 125075], ['$2,280', 228000], ['0,50', 50], ['12.345', 1234500]] as const) assert.equal(readAmount(text), cents, text);
  for (const text of ['', ' ', 'abc', '1,2,3', '-5', '12.', '1.2345', '5e3', '0.050', '0,100', '00.500', '$0.025']) assert.equal(readAmount(text), null, text);
});

test('the most that the pot can put on a card', () => {
  for (let pot = 0; pot < 5000; pot++) { const most = mostToLoad(pot); assert.ok(loadCost(most) <= pot && loadCost(most + 1) > pot, `${pot} at ${LOAD_FEE_PERCENT}%`); }
});

test('before the first tap the page asks the server for nothing', () => {
  assert.doesNotMatch(pages, /api\/status/);
  assert.match(read('web/src/stage.tsx').match(/const PICTURE[\s\S]*?\n\};/)![0], /pot: 0, fees: 0, cards: \[\], purchases: \[\], entries: \[\]/);
});
