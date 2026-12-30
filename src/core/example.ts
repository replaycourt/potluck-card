// The trip on the start page and in the story, worked out with the real rules, so that no number
// on the page can go stale. The simplest numbers there are: everyone pays in the same, and
// dinner uses up what is on the card.
import * as L from './ledger.ts';

export const CAST = ['Mia', 'Jonas', 'Ravi', 'Lou'];
export const PUT = 10_000;
export const LIMIT = 6000;
export const DINNER = { merchant: 'Dinner', cents: LIMIT };

function play() {
  const l = L.newLedger(LIMIT);
  CAST.forEach((name) => { L.addMember(l, name, name); L.pay(l, name, PUT); });
  const loaded = L.startCard(l);
  L.landLoad(l, loaded);
  l.card.status = 'active';
  l.lastDay = true;
  L.observe(l, { balance: loaded - DINNER.cents, frozen: false }, [{ id: 'dinner', ...DINNER, approved: true }]);
  L.claim(l, 'dinner', CAST[2], 'everyone');
  const costs = l.fees;
  return { costs, back: L.settle(l) };
}
const { costs, back } = play();
export const COSTS = costs;
export const BACK = back;
/** What each of four pays when they load $240 in all. */
export const EACH_OF_FOUR = Math.round((L.CARD_PRICE + L.loadFee(24_000)) / 4);
