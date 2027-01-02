import { useEffect, useRef, useState } from 'preact/hooks';
import type { Ref } from 'preact';
import qrcode from 'qrcode-generator';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import type { Entry, PublicCard, PublicMember, Receipt, TripView } from '../../src/core/protocol.ts';
import type { PageView } from './api.ts';
import { list, of, said, signed, t, to, usd } from './i18n.ts';
import { Card } from './card.tsx';
import { Check } from './check.tsx';
import { areFamilies, backGroups, feeBases, mayStayOut, notCounted, onCardAtEnd, realJoined } from './reading.ts';

const INK = '#10302B';

/** Counts from the old amount to the new one, so a change is seen as a change. */
export function Amount({ cents }: { cents: number }) {
  const [shown, setShown] = useState(cents);
  const from = useRef(cents);
  useEffect(() => {
    if (from.current === cents) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { from.current = cents; setShown(cents); return; }
    const start = from.current, t0 = performance.now();
    let id = 0;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 700), eased = 1 - (1 - k) ** 3;
      from.current = Math.round(start + (cents - start) * eased);
      setShown(from.current);
      if (k < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [cents]);
  return <>{usd(shown)}</>;
}

// ---- who ---------------------------------------------------------------------------

export const holderOf = (view: TripView, card: PublicCard): PublicMember => view.members.find((m) => m.id === card.holder)!;
export const nameOf = (view: TripView, id?: string) => view.members.find((m) => m.id === id)?.name ?? '';
export const paidIn = (view: TripView) => view.members.reduce((s, m) => s + m.paid, 0);

function payers(view: TripView, e: Entry): string {
  const paid = view.members.filter((m) => m.paid > 0), n = e.people ?? 0, examples = paid.filter((m) => m.example).length;
  const who = examples ? (examples === n ? t('{n} example families', { n }) : t('{n} people, {examples} of them example families', { n, examples }))
    : !areFamilies(view) ? (n === 1 ? t('1 person') : t('{n} people', { n }))
    : n === 1 ? t('1 family') : t('{n} families', { n });
  return e.each && n > 1 ? t('{who}, {each} each', { who, each: usd(e.each) }) : who;
}

// ---- the pot -----------------------------------------------------------------------

/** What is still there and what is not, on one scale, and how much that is for each family. */
export function Pot({ view, glass }: { view: TripView; glass?: Ref<HTMLDivElement> }) {
  const paid = paidIn(view), away = paid - view.pot, n = view.members.filter((m) => m.paid > 0).length;
  const part = view.pot / Math.max(1, n), about = !Number.isInteger(part), step = part >= 1000 ? 100 : 1, each = about ? Math.round(part / step) * step : part;
  const per = backGroups(view).length > 1 ? null /* not the same for all: somebody was not part of a bill, or has some of it on a card */ : !areFamilies(view) ? t(about ? 'about {each} per person' : '{each} per person', { each: usd(each) }) : t(about ? 'about {each} per family' : '{each} per family', { each: usd(each) });
  return <div class="glass" ref={glass}>
    {!paid ? <div class="away" style={{ flexGrow: 1 }}><b>{t('Still empty')}</b></div>
      : view.settled ? <div class="away" style={{ flexGrow: 1 }}><b>{view.settling ? t('Empty: what was left is on its way back.') : !areFamilies(view) ? t('Empty: what was left is back with everyone.') : t('Empty: what was left is back with the families.')}</b></div>
      : <>
        {view.pot > 0 && <div class="here" style={{ flexGrow: view.pot }}><b>{t('Left: {amount}', { amount: usd(view.pot) })}</b>{per && <span>{per}</span>}</div>}
        {away > 0 && <div class="away" style={{ flexGrow: away }}><b>{t('Not in the pot any more: {amount}', { amount: usd(away) })}</b></div>}
      </>}
  </div>;
}

/** What one entry says. `by` is the small line below it. */
function say(view: TripView, e: Entry): { text: string; by?: string } {
  const card = view.cards.find((c) => c.id === e.card), name = card ? holderOf(view, card).name : '';
  switch (e.kind) {
    case 'in': return { text: t('Paid in'), by: payers(view, e) };
    case 'card': return { text: t('Card for {name}', { name: to(name) }) };
    case 'bill': return { text: said(e.merchant!), by: t('paid by {name}', { name: to(name) }) };
    case 'load': return { text: t(!e.cents ? 'Money fetched onto {of} card' : card?.loading ? 'On its way to {of} card' : 'On {of} card', { of: of(name) }) };
    case 'lost': return { text: t(card?.closed ? 'Lost with {of} card' : 'Never arrived on {of} card', { of: of(name) }) };
    case 'over': return { text: t('Not paid from the pot') };
    case 'back': return { text: t('Back to everyone'), by: e.each ? (!areFamilies(view) ? t('{each} per person', { each: usd(e.each) }) : t('{each} per family', { each: usd(e.each) })) : backGroups(view).length > 1 ? t('not the same to everyone') : undefined };
  }
}
/** The fee, and on what it was taken where that is not the amount beside it. */
const feeText = (e: Entry, base: number | null, plain: string) => (base === null || base === -e.cents ? plain : t('Fee, {percent}% of {amount}', { percent: LOAD_FEE_PERCENT, amount: usd(base) }));
const same = (a: Entry, b: Entry) => JSON.stringify(a) === JSON.stringify(b);
const isNew = (e: Entry, before?: Entry[]) => !!before && !before.some((x) => same(x, e));

/** The entries before the last change, so that what is new can be marked. */
export function useBefore(view: TripView): Entry[] | undefined {
  const known = useRef<{ now: Entry[]; before?: Entry[] }>({ now: view.entries });
  const { now } = known.current;
  if (now !== view.entries && (now.length !== view.entries.length || !view.entries.every((e, i) => same(e, now[i])))) known.current = { now: view.entries, before: now };
  return known.current.before;
}

/** The sum beside the pot: every amount that made it what it is, in as few lines as possible. */
export function Tally({ view, before }: { view: PageView; before?: Entry[] }) {
  const list = view.entries, bases = feeBases(view), unused = view.unused?.length ?? 0, cards = list.filter((e) => e.kind === 'card'), bills = list.filter((e) => e.kind === 'bill'), many = bills.length > 3;
  const add = (all: Entry[], what: 'cents' | 'fee') => all.reduce((s, e) => s + e[what], 0);
  const row = (key: string, text: string, cents: number, fresh: boolean) => <div key={key} class={fresh ? 'fresh' : ''}><span>{text}</span><span>{signed(cents)}</span></div>;
  const two = (e: Entry, i: number) => [
    e.cents !== 0 && row(`${i}`, say(view, e).text, e.cents, isNew(e, before)),
    e.fee !== 0 && row(`${i}f`, feeText(e, bases[i], t('Fee for that, {percent}%', { percent: LOAD_FEE_PERCENT })), e.fee, isNew(e, before)),
  ];
  return <div class="tally">
    {!list.length && row('none', t('paid in'), 0, false)}
    {list.filter((e) => e.kind === 'in').map((e) => row('in', payers(view, e), e.cents, isNew(e, before)))}
    {cards.length + unused > 0 && row('cards', cards.length + unused === 1 ? t('1 card') : t('{n} cards', { n: cards.length + unused }), add(cards, 'cents') - unused * CARD_PRICE, cards.some((e) => isNew(e, before)))}
    {unused > 0 && row('unused', unused === 1 ? t('1 card never used, back in the pot') : t('{n} cards never used, back in the pot', { n: unused }), unused * CARD_PRICE, true)}
    {many && [row('bills', t('{n} payments', { n: bills.length }), add(bills, 'cents'), bills.some((e) => isNew(e, before))), row('fees', t('Fees for that'), add(bills, 'fee'), bills.some((e) => isNew(e, before)))]}
    {list.map((e, i) => (e.kind === 'in' || e.kind === 'card' || e.kind === 'back' || (many && e.kind === 'bill') ? null : two(e, i)))}
    {list.filter((e) => e.kind === 'back').map((e) => row('back', t('back to everyone'), e.cents, isNew(e, before)))}
    {list.length > 1 && <div class="now"><span>{t('in the pot')}</span><span>{usd(view.pot)}</span></div>}
  </div>;
}

/** Some people of a trip in a few words: by name, and only counted when they are most of all who have paid in. Once somebody real has joined, it says which of them are examples. */
export function named(view: TripView, who: PublicMember[]): string {
  if (who.length > 3 && who.length * 2 > view.members.filter((m) => m.paid > 0).length) return areFamilies(view) ? t('{n} families', { n: who.length }) : t('{n} people', { n: who.length });
  const names = (some: PublicMember[]) => list(some.map((m) => m.name)), examples = who.filter((m) => m.example), real = who.filter((m) => !m.example);
  if (!examples.length || !realJoined(view)) return names(who);
  return list([...real.map((m) => m.name), t(examples.length > 1 ? 'example families {names}' : 'example family {names}', { names: names(examples) })]);
}
/** Who is not part of a bill. */
export const without = (view: TripView, ids: string[]) => t('without {names}', { names: named(view, view.members.filter((m) => ids.includes(m.id))) });

/** Who gets how much back, when it is not the same for all. */
export function BackGroups({ view }: { view: TripView }) {
  return <div class="tally">{backGroups(view).map((g) => <div key={g.who[0].id}><span>{g.who.every((m) => m.example) ? named(view, g.who).replace(/^./, (c) => c.toUpperCase()) : named(view, g.who)}</span><span>{g.who.length > 1 ? t('{amount} each', { amount: usd(g.cents) }) : usd(g.cents)}</span></div>)}</div>;
}

/** Who is part of a bill: everybody at first. A tap takes somebody out, and another one takes them in again. */
export function Who({ view, out, onOut }: { view: TripView; out: string[]; onOut(out: string[]): void }) {
  const people = mayStayOut(view), examples = people.filter((m) => m.example), real = people.filter((m) => !m.example);
  const one = (m: PublicMember) => <label key={m.id} class={out.includes(m.id) ? 'out' : ''}><input type="checkbox" checked={!out.includes(m.id)} onChange={(e) => onOut(e.currentTarget.checked ? out.filter((x) => x !== m.id) : [...out, m.id])} /><span>{m.name}</span></label>;
  if (!people.length) return null;
  return <details class="who"><summary><span>{out.length ? without(view, out) : t('Everybody is part of it')}</span><b class="more">{t('Change')}</b><b class="less">{t('Done')}</b></summary>
    <p>{t('Is somebody not part of this bill? Tap them, before it is paid. The others share it.')}</p>
    {real.length > 0 && <div class="names">{real.map(one)}</div>}
    {examples.length > 0 && <><p><b>{t('Example families')}</b></p><div class="names">{examples.map(one)}</div></>}
  </details>;
}

/** Bank transfers that were announced and are not there yet: everybody sees them, and the pot does not count them. */
export function Coming({ view, me, closing }: { view: TripView; me?: string; /** Said before the pot is closed. */ closing?: boolean }) {
  const on = view.receipts.filter((r) => r.kind === 'pay' && r.state === 'waiting'), back = view.receipts.filter((r) => notCounted(r) > 0 && r.members![0] !== me) /* who it is about reads more at their own payments */, who = (r: Receipt, cents: number) => t('{name} ({amount})', { name: r.members![0] === me ? t('you') : nameOf(view, r.members![0]), amount: usd(cents) }), names = list(on.map((r) => (r.transfer!.came ? t('{name} ({amount}, {came} of it has arrived)', { name: r.members![0] === me ? t('you') : nameOf(view, r.members![0]), amount: usd(r.cents), came: usd(r.transfer!.came) }) : who(r, r.cents))));
  return <>
    {on.length > 0 && <p class={closing ? 'news' : 'note coming'}>{closing ? t('Still on its way by bank transfer: {names}. If you close the pot now, none of it counts: what has come and what still comes goes back.', { names }) : t('On its way by bank transfer, not in the pot yet: {names}.', { names })}</p>}
    {!closing && back.length > 0 && <p class="note coming">{t('Arrived but does not count, goes back to the bank: {names}.', { names: list(back.map((r) => who(r, notCounted(r)))) })}</p>}
  </>;
}

/** The list on the phones: every amount in the order in which it happened, each with its fee. */
export function List({ view, before, total }: { view: PageView; before?: Entry[]; /** Ends with what is in the pot. */ total?: boolean }) {
  const bases = feeBases(view), end = view.entries.findIndex((e) => e.kind === 'back');
  const unused = view.unused?.map((c) => <li key={c.id} class="fresh"><p><span>{t('Card for {name}', { name: to(nameOf(view, c.holder)) })}</span><span>{signed(-CARD_PRICE)}</span></p><p class="fee"><span>{t('never used, back in the pot')}</span><span>{usd(CARD_PRICE)}</span></p></li>);
  return <>
    <ul class="feed list">
      {view.entries.map((e, i) => { const { text, by } = say(view, e); return <>{i === end && unused}<li key={i} class={isNew(e, before) ? 'fresh' : ''}>
        <p><span>{text}</span>{e.cents !== 0 && <span>{signed(e.cents)}</span>}</p>
        {by && <small>{by}</small>}
        {e.without && <small class="apart">{without(view, e.without)}</small>}
        {e.fee !== 0 && <p class="fee"><span>{feeText(e, bases[i], t('Fee, {percent}%', { percent: LOAD_FEE_PERCENT }))}</span><span>{signed(e.fee)}</span></p>}
        <Check view={view} i={i} text={text} by={by} />
      </li></>; })}
      {end < 0 && unused}
    </ul>
    {total && view.entries.length > 1 && <p class="total"><span>{t('In the pot now')}</span><span>{usd(view.pot)}</span></p>}
  </>;
}

// ---- the cards ---------------------------------------------------------------------

const word = (c: PublicCard) => (c.frozen ? t('frozen') : c.checking ? t('being checked') : c.loading ? t('{amount} is on its way', { amount: usd(c.loading) }) : c.balance ? t('ready to pay') : t('empty'));

/** The card as it stands on a phone, never one that is closed: the news tells of that. `title`: whose it is, read out. */
export function PCard({ view, card, title, box }: { view: TripView; card: PublicCard; title: string; box?: Ref<HTMLDivElement> }) {
  const amount = usd(card.balance), state = word(card);
  return <Card box={box} look={card.frozen ? 'frozen' : card.balance ? 'loaded' : 'empty'} amount={amount} holder={holderOf(view, card).name} last4={card.last4} label={`${title}: ${amount}, ${state}`}>{state}</Card>;
}

/** What everyone should know about a card, in one sentence, or null when there is nothing to say. `me`: who reads it. */
export function cardNews(view: TripView, card: PublicCard, me?: string): string | null {
  const own = card.holder === me, whose = own ? t('your') : of(holderOf(view, card).name), amount = usd(card.left);
  if (card.closed) {
    const by = nameOf(view, card.lostBy), what = card.closed === 'gone' ? (own ? t('Your card does not work any more.') : t('{of} card does not work any more.', { of: whose }))
      : own ? t('{by} reported your card as lost. It is closed for good.', { by }) : card.lostBy === me ? t('You reported {of} card as lost. It is closed for good.', { of: whose }) : t('{by} reported {of} card as lost. It is closed for good.', { by, of: whose });
    return [what, card.notice && t(card.notice), card.left ? t('The {amount} on it is lost for everyone.', { amount }) : t('There was no money on it.')].filter(Boolean).join(' ');
  }
  if (card.checking) return own ? t('We are asking the card service about your card. Until the answer is there, nobody can pay with it.') : t('We are asking the card service about {of} card. Until the answer is there, nobody can pay with it.', { of: whose });
  if (card.frozen) {
    const by = nameOf(view, card.frozenBy);
    if (own) return card.frozenBy === me ? t('You froze your card. Nobody can pay with it.') : by ? t('{by} froze your card. Nobody can pay with it.', { by }) : t('Your card is frozen. Nobody can pay with it.');
    return me && card.frozenBy === me ? t('You froze {of} card. Nobody can pay with it.', { of: whose }) : card.frozenBy === card.holder ? t('{name} froze their own card. Nobody can pay with it.', { name: by! }) : by ? t('{by} froze {of} card. Nobody can pay with it.', { by, of: whose }) : t('{of} card is frozen. Nobody can pay with it.', { of: whose });
  }
  return card.notice ? t(card.notice) : null;
}

/** Whose the money is that is still on a card when the trip ends, and what can be done with it: there is no way back into the pot. */
export function leftover(view: TripView, card: PublicCard, me?: string): string | null {
  if (card.closed || !card.left) return null;
  const mine = card.holder === me, { name } = holderOf(view, card), { coming, held, own, others, back } = onCardAtEnd(view, card);
  return [
    coming > 0 && (view.settled ? t('{amount} had not arrived on {of} card when the pot was closed. It is lost for everyone.', { amount: usd(coming), of: mine ? t('your') : of(name) }) : t('{amount} is still on its way to {of} card. If the pot is closed before it arrives, it is lost for everyone.', { amount: usd(coming), of: mine ? t('your') : of(name) })),
    ...(!held ? [] : [ // what is the others' leaves nothing for the holder in the pot, so then there is no sum to tell
      mine ? t('{amount} is still on your card.', { amount: usd(held) }) : t('{amount} is still on {of} card.', { amount: usd(held), of: of(name) }),
      t('Money does not go back from a card into the pot.'),
      own > 0 && !others && (mine ? t('You keep {kept} of it, and get {back} from the pot: {all} together.', { kept: usd(own), back: usd(back), all: usd(back + own) }) : t('{name} keeps {kept} of it, and gets {back} from the pot: {all} together.', { name, kept: usd(own), back: usd(back), all: usd(back + own) })),
      own > 0 && others > 0 && (mine ? t('{owes} of it belongs to the others, {kept} to you.', { owes: usd(others), kept: usd(own) }) : t('{owes} of it belongs to the others, {kept} to {name}.', { owes: usd(others), kept: usd(own), name })),
      others > 0 && (view.settled ? (mine ? t('With a real card you could still spend it for everyone. This demo ends here.') : t('With a real card, {name} could still spend it for everyone. This demo ends here.', { name })) : !mine ? t('{name} can still spend it for everyone.', { name }) : t('Better spend it for everyone first.')),
    ]),
  ].filter(Boolean).join(' ');
}
/** What stays to be said about a card when the trip is over: the money left on it, that it was lost, or that the card service still owes an answer. */
export const afterwards = (view: TripView, card: PublicCard, me?: string) => (card.closed ? cardNews(view, card, me) : [leftover(view, card, me), card.notice && t(card.notice)].filter(Boolean).join(' '));

// ---- small things ------------------------------------------------------------------

export function Qr({ text, label }: { text: string; label: string }) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg class="qr" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label={label}><rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" /><path d={d} fill={INK} /></svg>;
}

/** One link to pass on: what it is for, a code to scan, and buttons to copy or send it. */
export function Invite({ title, text, url, hidden, self, selfText }: { title: string; text: string; url: string; /** The link lets people spend money: it is not written out. */ hidden?: boolean; /** Opens it in this browser as somebody else. */ self?: string; selfText?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { prompt(title, url); } };
  return <section class="invite">
    <Qr text={url} label={t('Code to scan: {title}', { title })} />
    <div>
      <h3>{title}</h3>
      <p>{text}</p>
      {!hidden && <p class="url">{url.replace(/^https?:\/\/|[^/]*$/g, '')}<wbr /><span>{url.replace(/.*\/|\?.*/g, '')}</span></p>}
      <div class="two">
        <button type="button" class="btn soft" onClick={copy}>{copied ? t('Copied') : t('Copy the link')}</button>
        {'share' in navigator && <button type="button" class="btn soft" onClick={() => navigator.share({ title: 'Potluck Card', url }).catch(() => {})}>{t('Send')}</button>}
      </div>
      {self && <a class="btn line" href={self} target="_blank" rel="noopener">{selfText}</a>}
    </div>
  </section>;
}
export const FamilyInvite = ({ url, self, everyone }: { url: string; self?: string; /** Friends: there is only this one link. */ everyone?: boolean }) => everyone
  ? <Invite title={t('Link for everyone')} text={t('Whoever has it pays in, sees everything and can then pay from the pot as well.')} url={url} self={self} selfText={t('Try it as somebody else')} />
  : <Invite title={t('Link for paying in')} text={t('Whoever has it pays in and sees every payment, but cannot spend anything.')} url={url} self={self} selfText={t('Try paying in yourself')} />;
export const CompanionInvite = ({ url }: { url: string }) => <Invite title={t('Link for those who pay the bills')} text={t('Whoever has it can take a card and spend the money in the pot. Give it only to people who are to pay for everyone.')} url={url} hidden />;

