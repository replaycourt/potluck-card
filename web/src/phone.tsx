import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { CARD_PRICE, LOAD_FEE_PERCENT, loadCost, loadFee, MAX_BILL, MAX_CARDS, MAX_PAY, mayAct, MIN_BILL, MIN_FIRST_LOAD, MIN_LOAD, mostToLoad, ownCard, partSoFar, TAKE_COST, toLoad, whereItWent } from '../../src/core/ledger.ts';
import { addedForCard, addedForTransfer, SHOPS } from '../../src/core/example.ts';
import { mayUnfreeze, offered, type Action, type PublicCard, type PublicMember, type Receipt, type TripView } from '../../src/core/protocol.ts';
import { readAmount } from './amount.ts';
import { ApiFailure } from './api.ts';
import { lang, list, of, plain, said, signed, t, to, unsaid, usd } from './i18n.ts';
import { afterwards, BackGroups, Coming, Who, Amount, cardNews, holderOf, leftover, List, nameOf, paidIn, PCard, Pot, useBefore } from './parts.tsx';
import { ontoCard, areFamilies, billAgain, type Typed, heldUp, rounding, sharedBy, backGroups, moreFrom, neverUsed, onCardAtEnd, transfersOf, usdcOf } from './reading.ts';
import { GoesBack, PlayBank, Waiting } from './transfer.tsx';
import { ownAddress, tappedPayIn, tookBack } from './wallet.ts';

type Send = (action: Action) => Promise<unknown>;

/** One thing at a time, and what went wrong stands next to the buttons. */
export function useSend(send: Send) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const run = async (action: Action): Promise<boolean> => {
    setBusy(true); setError(null);
    try { await send(action); return true; } catch (e) { setError(e instanceof ApiFailure ? e.message : t('Something went wrong. Try again.')); return false; } finally { setBusy(false); }
  };
  return { busy, error, run, clear: () => setError(null) };
}
type Run = ReturnType<typeof useSend>;

export const Problem = ({ text }: { text: string | null }) => (text ? <p class="problem" role="alert">{text}</p> : null);
const Money = ({ id, label, value, onInput }: { id: string; label: string; value: string; onInput(text: string): void }) =>
  <label class="field money" for={id}><span>{label}</span><span class="in"><input id={id} value={value} inputMode="decimal" autocomplete="off" maxLength={10} placeholder={lang === 'de' ? '0,00' : '0.00'} onInput={(e) => onInput(e.currentTarget.value)} /><i>$</i></span></label>;

// ---- a companion -------------------------------------------------------------------

/** The pot is not enough: what can be done about it. */
const moreNote = (view: TripView): string | null => ({
  them: view.everyonePays ? t('If more is needed, everyone can pay in more.') : areFamilies(view) ? t('If more is needed, the families can pay in more.') : t('If more is needed, the others can pay in more.'),
  'somebody new': view.everyonePays ? t('If more is needed, somebody else can join and pay in.') : t('If more is needed, somebody can join with the link for paying in.'), nobody: null,
})[moreFrom(view)];

/** Their own card: take one, fetch the money for a bill, pay it. `label`: what stands on the card. */
export function OwnCard({ view, me, on, label }: { view: TripView; me: PublicMember; on: Run; label: string }) {
  const card = ownCard(view, me.id), can = offered(view, me.id), old = view.cards.filter((c) => c.holder === me.id && c.closed);
  return <div class="own">
    {old.map((c) => <p key={c.id} class="news cold">{cardNews(view, c, me.id)}</p>)}
    {card ? <><PCard view={view} card={card} title={label} /><Bill key={card.id} view={view} me={me} card={card} on={on} /></>
      : <>
        <div class="none">{t('No card yet')}</div>
        {can.take ? <><button type="button" class="btn big" disabled={on.busy} onClick={() => on.run({ do: 'take' })}>{t('I take a card')}</button><p class="price">{t('It costs {card} once, paid from the pot.', { card: usd(CARD_PRICE) })}</p></>
          : <p class="note">{view.cards.length >= MAX_CARDS ? t(`A pot has at most ${MAX_CARDS} cards.`) : view.needed > 0 ? `${t('A card and the first money on it take at least {least} from the pot. {amount} of that is still missing.', { least: usd(TAKE_COST), amount: usd(view.needed) })}${view.members.some((m) => m.paid) ? ` ${moreNote(view) ?? ''}` : ''}` : null}</p>}
      </>}
  </div>;
}

/** What somebody has typed about a bill outlives loading the page again. */
const recallBill = (key: string): Typed | null => { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') as Typed | null; } catch { return null; } };
const keepBill = (key: string, bill: Typed) => { try { if (bill.what || bill.typed || bill.out?.length) sessionStorage.setItem(key, JSON.stringify(bill)); else sessionStorage.removeItem(key); } catch { /* no storage: then it is typed again */ } };

/** One field for the bill, and one button: it fetches what is missing on the card, and then it pays. */
function Bill({ view, me, card, on }: { view: TripView; me: PublicMember; card: PublicCard; on: Run }) {
  const key = `bill:${view.code}:${card.id}`, paid = view.purchases.filter((p) => p.card === card.id && p.approved).length;
  const [old] = useState(() => billAgain(recallBill(key), paid) ?? (card.plan ? { sum: plain(card.plan.cents), what: said(card.plan.what), typed: true, paid, out: card.plan.without } : null));
  const [sum, setSum] = useState(old?.sum || (card.balance ? plain(card.balance) : '')), [what, setWhat] = useState(old?.what ?? ''), [typed, setTyped] = useState(old?.typed ?? false), [out, setOut] = useState<string[]>(old?.out ?? []);
  useEffect(() => keepBill(key, { sum, what, typed, paid, out }), [sum, what, typed, out]);
  const mine = view.purchases.filter((p) => p.card === card.id), last = mine.at(-1), known = useRef(mine.length), [told, setTold] = useState(false);
  useEffect(() => { if (mine.length === known.current) return; known.current = mine.length; setTold(true); if (last?.approved) { setSum(''); setWhat(''); setTyped(false); setOut([]); } }, [mine.length]);
  useEffect(() => { if (!card.frozen && last?.reason === 'frozen') setTold(false); }, [card.frozen]); // that is over
  const cents = readAmount(sum), ok = cents !== null && cents >= MIN_BILL && cents <= MAX_BILL, need = ok ? toLoad(card, cents) : 0, enough = ok && !need;
  const most = mostToLoad(view.pot), moving = card.loading > 0, waiting = moving || card.checking;
  const news = cardNews(view, card, me.id);
  const share = ok && out.length && loadCost(need) <= view.pot ? sharedBy(view, card.id, out, cents, need) : null, nobody = out.length > 0 && !sharedBy(view, card.id, out, 0, 0).n;
  const pay = (look: string, text: string) => <button type="button" class={`btn ${look}`} disabled={on.busy || !card.can.shop || nobody} onClick={() => on.run({ do: 'shop', merchant: unsaid(what.trim()) || 'Bill', cents: cents!, ...(out.length ? { without: out } : {}) })}>{text}</button>;
  return <>
    {news && <p class={`news ${card.frozen ? 'cold' : ''}`} role="status">{news}</p>}
    {told && last && !on.busy && <p class={`news ${last.approved ? 'fresh' : ''}`} role="status">{last.approved ? last.merchant === 'Bill' ? t('Paid: {amount}', { amount: usd(last.cents) }) : t('Paid: {amount} for {what}.', { amount: usd(last.cents), what: said(last.merchant) }) : last.reason === 'frozen' ? t('Not paid: the card is frozen. No money has gone.') : last.reason === 'limit' ? t('Not paid: there is not enough on the card. No money has gone.') : t('Not paid: the card service said no. No money has gone.')}</p>}
    {moving ? <p class="news fresh" role="status">{t(card.status === 'issuing' ? 'Your card is being made, and {amount} is on its way to it.' : '{amount} is on its way to your card.', { amount: usd(card.loading) })}</p> : card.checking ? null : card.frozen ? enough && pay('soft', t('Try to pay {amount} all the same', { amount: usd(cents) })) : <form class="bill" onSubmit={(e) => e.preventDefault()}>
      <Money id={`sum-${card.id}`} label={t('How much is the bill?')} value={sum} onInput={(v) => { setSum(v); setTyped(v.trim() !== ''); setTold(false); }} />
      <label class="field" for={`what-${card.id}`}><span>{t('What is it for?')}</span><input id={`what-${card.id}`} value={what} maxLength={24} autocomplete="off" onInput={(e) => setWhat(e.currentTarget.value)} /></label>
      <div class="chips">{SHOPS.map((s) => <button type="button" key={s.merchant} aria-pressed={said(s.merchant) === what} onClick={() => { setWhat(said(s.merchant)); setTold(false); if (view.demo && !typed) setSum(plain(s.cents)); /* an amount to play with, never over one that somebody typed */ }}>{said(s.merchant)}</button>)}</div>
      <Who view={view} out={out} onOut={setOut} />
      {nobody ? <p class="note">{t('Somebody who has paid in has to be part of it.')}</p> : share && <p class="note">{t(share.most - share.least > rounding(view) ? (areFamilies(view) ? '{n} families share it, between {least} and {most} each.' : '{n} people share it, between {least} and {most} each.') : areFamilies(view) ? '{n} families share it, about {most} each.' : '{n} people share it, about {most} each.', { n: share.n, least: usd(share.least), most: usd(share.most) })} {share.rest ? t('They have no more than that in the pot. Who is not part of it pays the missing {rest}.', { rest: usd(share.rest) }) : t('Who is not part of it pays nothing.')}</p>}
      {sum.trim() !== '' && !ok ? <p class="note">{cents === null ? t('Please type an amount, such as 25 or 25.50.') : t('Pick an amount between $0.50 and $5,000.')}</p>
        : sum.trim() === '' && card.balance > 0 ? <p class="note">{t('There is {amount} on the card. Type in what the bill is, then you can pay it.', { amount: usd(card.balance) })}</p>
        : enough ? <><p class="note">{t('Now you would hold your phone to the card terminal. Here a tap is enough.')}</p>{pay('big', t('Pay {amount} now', { amount: usd(cents) }))}</>
        : need > 0 && loadCost(need) > view.pot ? <p class="note">{most >= (card.status === 'active' ? MIN_LOAD : MIN_FIRST_LOAD) ? t('The pot is not enough for that. {percent}% is added to whatever is fetched, so it is enough for a bill of up to {amount}.', { percent: LOAD_FEE_PERCENT, amount: usd(card.balance + most) }) : t('There is too little left in the pot to fetch money for that.')} {moreNote(view)}</p>
        : <>
          <button type="button" class="btn big" disabled={on.busy || !need || !card.can.load || nobody} onClick={() => on.run({ do: 'load', cents: cents!, what: unsaid(what.trim()), ...(out.length ? { without: out } : {}) })}>{need ? t('Fetch {amount} onto the card', { amount: usd(need) }) : t('Fetch the money from the pot')}</button>
          <p class="price">{need ? t('The card service takes {percent}% for that: {fee}, also from the pot.', { percent: LOAD_FEE_PERCENT, fee: usd(loadFee(need)) }) : t('The card service takes {percent}% for that, also from the pot.', { percent: LOAD_FEE_PERCENT })}</p>
          {need > 0 && need > cents! - card.balance && <p class="note">{t('Less than {amount} cannot be fetched. What is left over stays on the card for the next bill.', { amount: usd(need) })}</p>}
        </>}
    </form>}
    {card.frozen && !mayUnfreeze(card, me.id) && <p class="note">{t('Only the others can unfreeze it, or report it as lost.')}</p>}
    {(!waiting || card.frozen) && offered(view, me.id).freeze && <button type="button" class="btn line" disabled={on.busy} onClick={() => on.run({ do: 'freeze', card: card.id, on: !card.frozen })}>{card.frozen ? t('Unfreeze my card') : t('Freeze my card')}</button>}
  </>;
}

/** The card of somebody else: it can be frozen when its phone is lost, and given up for good. */
export function OtherCard({ view, me, card, on, brief }: { view: TripView; me: PublicMember; card: PublicCard; on: Run; /** In the story: only freeze and unfreeze. */ brief?: boolean }) {
  const [sure, setSure] = useState(false);
  const name = holderOf(view, card).name, news = cardNews(view, card, me.id), may = mayAct(view, me), freeze = may && card.can.freeze, lose = may && card.can.lose && !brief;
  const tap = (text: string, action: Action) => <button type="button" class="btn line" disabled={on.busy} onClick={() => on.run(action)}>{text}</button>;
  return <div class="lost">
    {!brief && <p class="row"><b>{t('{of} card', { of: of(name) })}</b>{!card.closed && <b>{usd(card.balance)}</b>}</p>}
    {!brief && card.loading > 0 && <p>{t('{amount} is on its way to it.', { amount: usd(card.loading) })}</p>}
    {news && !(brief && card.frozen) && <p>{news}</p>}
    {sure && lose ? <>
      <p>{card.left ? t('Is the card really lost? Then it is closed for good, and the {amount} on it is lost for everyone.', { amount: usd(card.left) }) : t('Is the card really lost? Then it is closed for good.')}</p>
      <div class="two"><button type="button" class="btn soft" disabled={on.busy} onClick={async () => { await on.run({ do: 'lose', card: card.id }); setSure(false); }}>{t('Yes, it is lost')}</button><button type="button" class="btn soft" onClick={() => setSure(false)}>{t('No')}</button></div>
    </> : !freeze ? null : !card.frozen ? <><p>{t('If {name} loses the phone:', { name })}</p>{tap(t('Freeze the card'), { do: 'freeze', card: card.id, on: true })}</>
      : <><p>{t('Is the phone back?')}</p>{tap(t('Unfreeze the card'), { do: 'freeze', card: card.id, on: false })}{lose && <><p>{t('Is it still gone? Only this closes the card for good:')}</p><button type="button" class="btn line" onClick={() => setSure(true)}>{t('Report the card as lost')}</button></>}</>}
  </div>;
}

/** Why the trip cannot be settled right now: the same reasons, in the same order, as on the server. */
const whyNotOver = (view: TripView, me: PublicMember): string => [
  view.receipts.some((r) => r.kind === 'pay' && r.state === 'sending') ? t('A payment is still on its way into the pot. Try again in a moment.')
    : view.cards.some((c) => !c.closed && c.loading) ? t('Money is still on its way to a card. Try again in a moment.')
    : view.cards.some((c) => c.checking) ? t('We are still checking the last purchase. Try again in a moment.') : null,
  // Said in any case: when the card service is slow, waiting alone does not help.
  ...heldUp(view, me.id).map(({ card: c, way }) => {
    const mine = c.holder === me.id, whose = { of: of(holderOf(view, c).name) };
    return way === 'ask the others' ? t('{by} froze your card. The pot can be closed once the others have unfrozen it, or reported it as lost.', { by: nameOf(view, c.frozenBy) })
      : mine ? t('Your card is frozen. The pot can be closed once you have unfrozen it.')
      : way === 'unfreeze' ? t('{of} card is frozen. The pot can be closed once you have unfrozen it.', whose)
      : t('{of} card is frozen. The pot can be closed once you have unfrozen it, or reported it as lost.', whose);
  }),
].filter(Boolean).join(' ');

/** Why more comes back than there is in the pot: behind the sum for everyone, or behind what `only` one person gets. */
function unusedNote(view: TripView, me: PublicMember, only?: string): string | null {
  const { holders, cents, included } = neverUsed(view, only), amount = usd(cents), n = holders.length;
  if (included === 'nothing') return null;
  return [
    n > 1 ? t('{n} cards were never used.', { n }) : holders[0] === me.id ? t('Your card was never used.') : t('{of} card was never used.', { of: of(nameOf(view, holders[0])) }),
    included === 'part' ? (n > 1 ? t('Their {amount} comes back to everyone, and your part of it is included here.', { amount }) : t('Its {amount} comes back to everyone, and your part of it is included here.', { amount }))
      : n > 1 ? t('Their {amount} comes back too and is included here.', { amount }) : t('Its {amount} comes back too and is included here.', { amount }),
  ].join(' ');
}

/** The end of the trip: first what will happen, then the button that does it. */
export function Settle({ view, me, on }: { view: TripView; me: PublicMember; on: Run }) {
  const [open, setOpen] = useState(false);
  if (!mayAct(view, me) || !view.members.some((m) => m.paid)) return null;
  const paid = view.members.filter((m) => m.paid), parts = paid.map((m) => m.back).sort((a, b) => a - b), least = usd(parts[0]), most = usd(parts.at(-1)!), alike = backGroups(view).length === 1;
  const extra = unusedNote(view, me);
  return !open ? <div class="settle"><h3>{t('Is everything paid?')}</h3><button type="button" class="btn" onClick={() => setOpen(true)}>{t('Close the pot and pay back the rest')}</button></div> : <div class="settle">
    <h3>{t('Pay back the rest?')}</h3>
    <p>{!view.back ? t('Nothing is left in the pot.') : paid.length === 1 ? (paid[0].id === me.id ? t('{amount} is paid back to you.', { amount: usd(view.back) }) : t('{amount} is paid back to {name}.', { amount: usd(view.back), name: paid[0].name })) : least === most ? (!areFamilies(view) ? t('{amount} is paid back, {each} to each person.', { amount: usd(view.back), each: most }) : t('{amount} is paid back, {each} to each family.', { amount: usd(view.back), each: most })) : alike ? t('{amount} is paid back, about {each} each.', { amount: usd(view.back), each: least }) : t('{amount} is paid back, not the same to everyone.', { amount: usd(view.back) })} {extra && `${extra} `}{t('After that nobody can pay from the pot any more.')}</p>
    {!alike && view.back > 0 && <BackGroups view={view} />}
    <Coming view={view} me={me.id} closing />
    {view.cards.map((c) => { const text = leftover(view, c, me.id); return text && <p key={c.id} class="news">{text}</p>; })}
    {view.can.settle ? <button type="button" class="btn big" disabled={on.busy} onClick={() => on.run({ do: 'settle' })}>{view.back ? t('Pay back {amount} now', { amount: usd(view.back) }) : t('Close the pot')}</button> : <p class="note" role="status">{whyNotOver(view, me)}</p>}
    <button type="button" class="btn line" onClick={() => setOpen(false)}>{t('Not yet')}</button>
  </div>;
}

/** Everything a companion does, one below the other. In the story two of them stand side by side. */
export function Companion({ view, me, send, label, noEnd }: { view: TripView; me: PublicMember; send: Send; label: string; /** The end of the trip stands somewhere else. */ noEnd?: boolean }) {
  const on = useSend(send), others = view.cards.filter((c) => c.holder !== me.id);
  return <>
    <OwnCard view={view} me={me} on={on} label={label} />
    <Problem text={on.error} />
    {others.length > 0 && <div class="others"><h3>{others.length === 1 ? t('The other card') : t('The other cards')}</h3>{others.map((c) => <OtherCard key={c.id} view={view} me={me} card={c} on={on} />)}</div>}
    {!noEnd && <Settle view={view} me={me} on={on} />}
  </>;
}

// ---- paying in, and what comes back ------------------------------------------------

function ReceiptLink({ receipt }: { receipt?: Receipt }) {
  if (!receipt) return null;
  if (receipt.signature) return <a class="receipt" href={`https://explorer.solana.com/tx/${receipt.signature}?cluster=devnet`} target="_blank" rel="noreferrer">{t('Receipt on the test network')}</a>;
  return <span class="receipt">{receipt.state === 'sending' ? t('On its way') : t('Test money: nothing was really sent.')}</span>;
}

/** The payment by bank card: what it will be, with the test card that is filled in already. */
function ByCard({ cents, busy, onPay, onBack }: { cents: number; busy: boolean; onPay(): void; onBack(): void }) {
  return <div class="bankcard">
    <h2>{t('Pay by bank card')}</h2>
    <p class="note">{t('This is a test card, filled in already. Nobody is charged, and you cannot type in a card of your own.')}</p>
    <dl><div><dt>{t('Card number')}</dt><dd>4242 4242 4242 4242</dd></div><div><dt>{t('Valid until')}</dt><dd>12/34</dd></div><div><dt>{t('Security code')}</dt><dd>123</dd></div></dl>
    <button type="button" class="btn big" disabled={busy} onClick={onPay}>{t('Pay {amount} now', { amount: usd(cents) })}</button>
    <button type="button" class="btn line" onClick={onBack}>{t('Back')}</button>
    <p class="note">{t('For experts: Stripe, in test mode.')}</p>
  </div>;
}

/** Paying in with digital dollars: from a test wallet that this phone keeps. Only here the page says what USDC is. */
function ByUsdc({ cents, own, before, busy, onPay, onBack }: { cents: number; /** The key of this phone will be used. */ own: boolean; /** Something was paid by bank card or bank transfer before. */ before: boolean; busy: boolean; onPay(): void; onBack(): void }) {
  const [address, setAddress] = useState<string | null>(null), amount = plain(cents);
  useEffect(() => { ownAddress().then(setAddress); }, []);
  return <div class="bankcard">
    <h2>{t('Pay with USDC')}</h2>
    <p class="note">{t('USDC are digital dollars: one USDC is meant to be worth one dollar at any time. People keep them in a wallet on their phone.')}</p>
    <dl><div><dt>{own ? t('From the test wallet of this phone') : t('From a test wallet that the demo keeps for you')}</dt><dd>{(own && address) || t('Test wallet')}</dd></div><div><dt>{t('Amount')}</dt><dd>{amount} USDC</dd></div><div><dt>{t('Network')}</dt><dd>{t('Solana, test network')}</dd></div></dl>
    <button type="button" class="btn big" disabled={busy} onClick={onPay}>{t('Pay {amount} USDC now', { amount })}</button>
    <button type="button" class="btn line" onClick={onBack}>{t('Back')}</button>
    <p class="note">{t('The demo made this wallet for you and fills it with test dollars when you pay. They are worth nothing, and no wallet of your own is touched.')} {before ? t('What is left at the end goes back first the way you paid before, and the rest of it in USDC.') : own ? t('What is left at the end comes back into it.') : t('What is left at the end comes back in USDC.')}</p>
    <p class="note">{t('For experts: Circle’s test USDC on Solana devnet. All of {amount} counts here. In the test network only a ten-thousandth of it moves, {moved} USDC, because test dollars are scarce.', { amount: usd(cents), moved: String(cents / 1_000_000).replace('.', lang === 'de' ? ',' : '.') })}</p>
  </div>;
}

/** Money that a payment service took after all and could not give back: said until the trip is deleted, whatever was paid since. */
function Stuck({ view, me }: { view: TripView; me: PublicMember }) {
  const cents = ontoCard(view, me.id).stuck;
  return cents ? <p class="news" role="status">{t('The payment service took {amount} from the card after all, and giving it back did not work. It was test money.', { amount: usd(cents) })}</p> : null;
}

function PayIn({ view, me, send }: { view: TripView; me: PublicMember; send: Send }) {
  const on = useSend(send), room = MAX_PAY - me.paid, [open, setOpen] = useState(false), [text, setText] = useState(''), [way, setWay] = useState<'card' | 'usdc' | null>(null), usdc = view.chain === 'devnet';
  const mine = view.receipts.filter((r) => r.kind === 'pay' && r.members?.[0] === me.id), last = mine.at(-1), sending = last?.state === 'sending', { waiting, over, late } = transfersOf(view, me.id), from = usdcOf(view, me.id).last;
  const first = !me.paid && !me.goes, typed = readAmount(text), cents = open ? typed : Math.min(view.suggested, room), ok = cents !== null && cents >= 100 && cents <= room;
  // Who has nothing left, or never paid in, first shares what was paid before.
  const has = view.members.reduce((s, m) => s + m.left, 0), sofar = (first || open) && ok && !me.left && has < paidIn(view) ? partSoFar(view, has, me.id, cents) : 0;
  const own = ownCard(view, me.id), kept = own ? onCardAtEnd(view, own).own : 0;
  const others = view.cards.reduce((s, c) => s + (c.closed ? 0 : c.owes), 0), holding = view.cards.filter((c) => !c.closed && c.owes > 0).length; // what the others would lose if the trip ended now
  const pay = async () => { tappedPayIn(view.code, cents!); if (await on.run({ do: 'pay', cents: cents! })) { setOpen(false); setText(''); } else tookBack(view.code, cents!); setWay(null); };
  const payByCard = async () => { if (await on.run({ do: 'pay', cents: cents!, by: 'card' })) { setOpen(false); setText(''); } setWay(null); };
  const payByTransfer = async () => { if (await on.run({ do: 'pay', cents: cents!, by: 'transfer' })) { setOpen(false); setText(''); } };
  return <section class="payin">
    <Stuck view={view} me={me} />
    {me.paid > 0 && <p class="paid"><span>{t('You have paid in {amount}.', { amount: usd(me.paid) })}</span>{!sending && <ReceiptLink receipt={mine.findLast((r) => !r.by && (r.state === 'confirmed' || r.state === 'offline'))} />}</p>}
    {!sending && last?.by && (last.state === 'confirmed' || last.state === 'offline') && <p class="note">{last.by === 'transfer' ? t('Paid by bank transfer, in test money.') : t('Paid with a test card.')}</p>}
    {from && <p class="note">{from === 'own' ? t('Paid with USDC from the test wallet of this phone. It signed the payment with a key that only this phone has.') : t('Paid with USDC from a test wallet that the demo keeps for you.')}</p>}
    <GoesBack over={over} late={late} />
    {sending ? <p class="news fresh" role="status">{last!.by === 'transfer' && !last!.transfer ? t('The account for your transfer is being opened.') : t('Your {amount} is on its way into the pot.', { amount: usd(last!.cents) })}</p>
      : waiting ? <Waiting receipt={waiting} busy={on.busy} onArrive={(cents) => on.run({ do: 'arrive', receipt: waiting.id, cents })} onWithdraw={() => on.run({ do: 'withdraw', receipt: waiting.id })} />
      : !offered(view, me.id).pay || room < 100 ? null
      : way === 'card' && ok ? <ByCard cents={cents} busy={on.busy} onPay={payByCard} onBack={() => setWay(null)} />
      : way === 'usdc' && usdc && ok ? <ByUsdc cents={cents} own={!!me.wallet} before={mine.some((r) => r.by && r.state === 'confirmed')} busy={on.busy} onPay={pay} onBack={() => setWay(null)} />
      : <>
        {last?.state === 'refused' && <p class="news" role="status">{last.by === 'transfer' ? t('No account could be opened for a transfer. Nothing was paid, and there are other ways.') : t('The payment by bank card did not work. Nothing was paid.')}</p>}
        {last?.state === 'withdrawn' && <p class="note" role="status">{t('Your transfer of {amount} does not count any more. Should it still arrive, it goes back to the account it came from.', { amount: usd(last.cents) })}</p>}
        {last?.state === 'unclear' && <p class="news" role="status">{t('The payment service does not answer, so nothing went into the pot. If it did take {amount} from the card, that goes back onto it by itself.', { amount: usd(last.cents) })}</p>}
        {first && <h2>{t('Pay in your part')}</h2>}
        {open && <Money id="payin" label={t('How much do you pay in?')} value={text} onInput={setText} />}
        {open && text.trim() !== '' && !ok && <p class="note">{typed === null ? t('Please type an amount, such as 25 or 25.50.') : typed < 100 ? t('Chip in at least $1.') : t('At most $500 per person in this demo.')}</p>}
        {(first || open) && view.bank && <button type="button" class="btn big" disabled={on.busy || !ok} onClick={() => setWay('card')}>{ok ? t('Pay {amount} by bank card', { amount: usd(cents) }) : t('Pay by bank card')}</button>}
        {(first || open) && view.bank && <p class="way-note">{ok ? t('There at once. With real money the fee would be {fee}.', { fee: usd(addedForCard(cents)) }) : t('There at once.')}</p>}
        {(first || open) && view.bank && <button type="button" class="btn soft" disabled={on.busy || !ok} onClick={payByTransfer}>{t('Pay by bank transfer')}</button>}
        {(first || open) && view.bank && <p class="way-note">{ok ? t('Takes one to three working days. With real money the fee would be {fee}.', { fee: usd(addedForTransfer(cents)) }) : t('Takes one to three working days.')}</p>}
        {(first || open) && (usdc
          ? <button type="button" class={`btn ${view.bank ? 'soft' : 'big'}`} disabled={on.busy || !ok} onClick={() => setWay('usdc')}>{t('Pay with USDC (digital dollars)')}</button>
          : <button type="button" class={`btn ${view.bank ? 'soft' : 'big'}`} disabled={on.busy || !ok} onClick={pay}>{view.bank ? t('Try it without a card') : ok ? t('Pay in {amount} of test money', { amount: usd(cents) }) : t('Pay in')}</button>)}
        {(first || open) && usdc && <p class="way-note">{t('For those who have digital dollars. There at once, for a fee of less than a cent.')}</p>}
        {sofar > 0 && <p class="note">{t('{amount} of that is your share of what has been paid so far.', { amount: usd(sofar) })}</p>}
        {first && <p class="note">{t('The pot also pays the costs: {card} for each card, and {percent}% of what goes from the pot onto a card. What is left at the end comes back to you.', { card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT })}</p>}
        <button type="button" class="btn line" onClick={() => { setOpen(!open); setText(''); }}>{open ? t('Not now') : first ? t('Another amount') : me.paid ? t('Pay in more') : t('Pay something in myself')}</button>
      </>}
    <Problem text={on.error} />
    {me.paid > 0 && !sending && <p class="note">{kept > 0 ? t('If the pot were closed now, you would get {amount} from it and keep {kept} on your card.', { amount: usd(me.back), kept: usd(kept) }) : t('If the pot were closed now, you would get {amount} back.', { amount: usd(me.back) })} {unusedNote(view, me, me.id)}{others > 0 && ` ${holding > 1 ? t('{amount} from the pot has been fetched onto cards for bills, beyond what their holders paid in. If some of it is not needed, it stays on those cards.', { amount: usd(others) }) : t('{amount} from the pot has been fetched onto a card for a bill, beyond what its holder paid in. If some of it is not needed, it stays on that card.', { amount: usd(others) })}`}</p>}
  </section>;
}

/** A transfer that was not there in time. It can still come, and then it goes back. */
function TooLate({ view, me, send }: { view: TripView; me: PublicMember; send: Send }) {
  const on = useSend(send), { missed, over, late } = transfersOf(view, me.id);
  return <>
    <GoesBack over={over} late={late} />
    {missed && !missed.transfer!.came && <><p class="note">{t('Your transfer of {amount} does not count any more. Should it still arrive, it goes back to the account it came from.', { amount: usd(missed.cents) })}</p><PlayBank receipt={missed} busy={on.busy} onArrive={(cents) => on.run({ do: 'arrive', receipt: missed.id, cents })} /></>}
    <Problem text={on.error} />
  </>;
}

/** What became of what somebody paid in. The lines add up to what comes back. */
function Back({ view, me, send }: { view: TripView; me: PublicMember; send: Send }) {
  const { back: toBank } = transfersOf(view, me.id);
  if (!me.paid) return <><p class="news">{t('The pot is closed, and everything is settled.')}</p><Stuck view={view} me={me} /><TooLate view={view} me={me} send={send} /></>;
  // What the others bear is either money left on somebody's card, or the part of those whose money ran out.
  const owed = view.cards.reduce((s, c) => s + c.owes, 0) / view.members.filter((m) => m.paid).length;
  const { spent, costs, carried } = whereItWent(view, me.id), onCard = owed > 0 && Math.abs(carried - owed) < 5, backs = view.receipts.filter((r) => r.kind === 'back' && r.members?.includes(me.id));
  const wallet = usdcOf(view, me.id).back, onto = ontoCard(view, me.id), receipt = backs.find((r) => !r.by), sending = backs.some((r) => r.state === 'sending');
  const rows: [string, number][] = [[t('You paid in'), me.paid], [t('For what was paid'), -spent], [t('For cards and fees'), -costs], [t('Lost with a card'), -me.lost], [t('Still on your card'), -me.keeps], [onCard ? t('Left on somebody’s card') : carried > 0 ? t('Taken over for others') : t('Taken over by the others'), -carried]];
  return <section class="payin">
    <p class="home"><span>{sending ? t('On its way back to you') : t('Back to you')}</span><strong><Amount cents={me.back} /></strong></p>
    <div class="tally sum-back">{rows.filter(([, c]) => c).map(([text, c]) => <div key={text}><span>{text}</span><span>{signed(c)}</span></div>)}<div class="now"><span>{t('Back to you')}</span><span>{usd(me.back)}</span></div></div>
    {Math.abs(carried) > rounding(view) && !onCard && <p class="note">{t('Taken over means: what somebody paid in was not enough for their part, so the others bear the rest.')}</p>}
    {onto.confirmed > 0 && <p class="note">{onto.confirmed === me.back ? t('All of it is back on the bank card, a test card.') : t('{amount} of that is back on the bank card, a test card.', { amount: usd(onto.confirmed) })}</p>}
    {onto.sending > 0 && <p class="note">{t('{amount} of that is on its way back onto the bank card.', { amount: usd(onto.sending) })}</p>}
    {onto.offline > 0 && <p class="note">{t('{amount} of that did not get back onto the bank card. It was test money.', { amount: usd(onto.offline) })}</p>}
    <Stuck view={view} me={me} />
    {wallet > 0 && <p class="note">{wallet === me.back ? t('All of it is back in the test wallet of this phone, in USDC.') : t('{amount} of that is back in the test wallet of this phone, in USDC.', { amount: usd(wallet) })}</p>}
    {toBank > 0 && <p class="note">{toBank === me.back ? t('All of it goes back to the bank account it came from. In this test that is only acted out.') : t('{amount} of that goes back to the bank account it came from. In this test that is only acted out.', { amount: usd(toBank) })}</p>}
    <TooLate view={view} me={me} send={send} />
    {(receipt || (!onto.any && !toBank)) && <ReceiptLink receipt={receipt} />}
  </section>;
}

function People({ view, me }: { view: TripView; me: PublicMember }) {
  const people = view.members.filter((m) => !m.example), examples = view.members.filter((m) => m.example), paid = view.members.filter((m) => m.paid).length;
  const row = (key: string, name: string, cents: number) => <li key={key}><span>{name}</span><span>{cents ? usd(cents) : transfersOf(view, key).waiting ? t('on its way') : t('not yet')}</span></li>;
  return <details class="people"><summary>{t('Who has paid in: {n}', { n: paid })}</summary><ul>
    {people.filter((m) => !m.goes || m.paid || view.everyonePays).map((m) => row(m.id, m.id === me.id ? t('You') : m.name, m.paid))}
    {examples.length > 0 && row('examples', t('{n} example families', { n: examples.length }), examples.reduce((s, m) => s + m.paid, 0))}
  </ul></details>;
}

/** The whole screen of one person on a real phone, in the order in which they need it. */
export function Phone({ view, me, send }: { view: TripView; me: PublicMember; send: Send }) {
  const before = useBefore(view), may = mayAct(view, me), acts = may && !view.settled;
  const going = view.members.filter((m) => m.goes).map((m) => m.name);
  const pot = <section class="potpart"><h2>{t('In the pot: {amount}', { amount: usd(view.pot) })}</h2>{view.entries.length > 0 && <Pot view={view} />}<Coming view={view} me={me.id} /></section>;
  const left: ComponentChildren = view.settled && view.cards.map((c) => { const text = afterwards(view, c, me.id); return text && <p key={c.id} class="news">{text}</p>; });
  return <>
    {view.notice && <p class="news" role="status">{t(view.notice)}</p>}
    {acts ? <><h2>{t('In the pot: {amount}', { amount: usd(view.pot) })}</h2><Coming view={view} me={me.id} /><Companion view={view} me={me} send={send} label={t('Your card')} /><PayIn view={view} me={me} send={send} /></>
      : view.settled ? <><Back view={view} me={me} send={send} />{left}{pot}</>
      : me.paid ? <>{pot}<PayIn view={view} me={me} send={send} /></> : <><PayIn view={view} me={me} send={send} />{pot}</>}
    {!acts && !view.settled && view.cards.map((c) => { const text = cardNews(view, c, me.id); return text && <p key={c.id} class={`news ${c.frozen ? 'cold' : ''}`}>{text}</p>; })}
    {view.entries.length > 0 && <section class="all"><h2>{t('All payments')}</h2><List view={view} before={before} total /></section>}
    {!may && !view.settled && <p class="quiet">{view.everyonePays ? t('Pay in first, then you can take a card.') : going.length ? t(going.length === 1 ? 'You see every payment. Only {name} can pay from the pot.' : 'You see every payment. Only {names} can pay from the pot.', { name: going[0], names: list(going) }) : t('You see every payment. Only the people chosen for it can pay from the pot.')}</p>}
    {may && <People view={view} me={me} />}
  </>;
}
