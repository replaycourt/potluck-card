import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { CARD_PRICE, LOAD_FEE_PERCENT, loadCost, loadFee, MAX_PAY, MIN_LOAD, partSoFar, payFirst, type Purchase } from '../../src/core/ledger.ts';
import type { Action, PublicMember, Receipt, TripView } from '../../src/core/protocol.ts';
import { ApiFailure } from './api.ts';
import { money, short, t, whole } from './i18n.ts';
import { Amount, CardLine, leftOf, OwnPot, Pot, seatStyle } from './parts.tsx';

export const SHOPS = [{ merchant: 'Dinner', cents: 4820 }, { merchant: 'Tram tickets', cents: 1240 }, { merchant: 'Surf lesson', cents: 8500 }];
const STEP = 1000; // ten dollars
const link = (r?: Receipt) => r?.signature ? `https://explorer.solana.com/tx/${r.signature}?cluster=devnet` : null;

function ReceiptLine({ receipt }: { receipt?: Receipt }) {
  if (!receipt) return <span class="receipt">{t('The pot was empty at the end')}</span>;
  const url = link(receipt);
  if (url) return <a class="receipt" href={url} target="_blank" rel="noreferrer">{t('See the receipt')}</a>;
  return <span class="receipt">{receipt.state === 'sending' ? t('On its way') : t('Test money: nothing was really sent')}</span>;
}

type MakeButton = (key: string, label: string, action: Action, look?: string, off?: boolean) => ComponentChildren;

export interface PhoneProps {
  view: TripView;
  me: PublicMember;
  send(action: Action): Promise<unknown>;
  hint?: string | null;
  /** The amount the phone suggests first. */
  start?: number;
  /** One of four on the stage: smaller, and the price stands beside the phones instead. */
  compact?: boolean;
  /** This phone paid last, so it gets the question in full. */
  asked?: boolean;
  /** Part of the story: shows only what the current step is about, and only the button it uses. */
  story?: boolean;
}

/** One person's screen. The same component runs on a real phone and four times on the stage. */
export function Phone({ view, me, send, hint, start, compact, asked, story }: PhoneProps) {
  const [sheet, setSheet] = useState<'pay' | 'first' | 'shop' | 'settle' | null>(null); // first: pay in what is missing for the open purchase
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState(false); // this phone pressed "pay", or its owner said "It was me"
  const [notMe, setNotMe] = useState<string | null>(null);
  const [later, setLater] = useState(false); // joined, but wants to look around before paying
  const canAdd = view.can.pay && MAX_PAY - me.paid >= STEP;
  const card = view.card, ready = card.status === 'active', { checking, notice, can } = view;
  const open = !view.settled ? view.purchases.find((p) => p.approved && !p.claimedBy) : undefined;
  const paying = view.receipts.some((r) => r.kind === 'pay' && r.member === me.id && r.state === 'sending');
  useEffect(() => { if (view.settled) setSheet(null); }, [view.settled]);
  useEffect(() => { if (open) setSheet(null); else { setMine(false); setSheet((now) => (now === 'first' ? null : now)); } }, [open?.id]);

  const latest = view.purchases.at(-1);
  // Declined, or given up after checking because it never arrived: there is nothing to ask.
  useEffect(() => { if (latest && !latest.approved) setMine(false); }, [latest?.id]);
  const wasChecking = useRef(false);
  useEffect(() => { if (wasChecking.current && !checking && !open) setMine(false); wasChecking.current = checking; }, [checking]);

  const run = async (key: string, action: Action) => {
    setBusy(key); setError(null);
    const from = sheet;
    if (action.do === 'shop') { setMine(true); setNotMe(null); }
    try { await send(action); setSheet((now) => (now === from ? null : now)); } // not one that was opened meanwhile
    catch (e) { setError(e instanceof ApiFailure ? e.message : t('Something went wrong. Try again.')); if (action.do === 'shop') setMine(false); } finally { setBusy(null); }
  };
  const button: MakeButton = (key, label, action, look = '', off = false) =>
    <button type="button" class={`btn ${look} ${hint === key ? 'hint' : ''}`} disabled={busy !== null || off} onClick={() => run(key, action)}>{busy === key ? t('One moment') : t(label)}</button>;
  const back = <button type="button" class="btn line" onClick={() => setSheet(null)}>{t('Back')}</button>;

  const say = story ? whole : short; // in the story the cents only get in the way
  /** What becomes of the money the pot does not have any more. `onCard` is the text for a card that works. */
  const stays = (onCard: string) => t(!ready ? '{amount} is on its way to a card that may never come. It cannot be paid back.' : view.cardGone ? '{amount} was on the card and is gone with it.' : onCard, { amount: say(view.onCardAtEnd) });

  const lacks = open ? payFirst(view, me.id, open.cents, STEP) : 0; // what this person lacks to take it for themselves
  const first = sheet === 'first' && lacks > 0; // somebody else paying in can make it enough

  let body: ComponentChildren;
  if (view.settled) {
    body = <>
      <div class="big"><Amount cents={me.back} /></div>
      <p class="cap">{view.settling ? t('on its way back to you') : me.paid ? t('back to you, of the {paid} you paid in', { paid: short(me.paid) }) : t('back to you')}</p>
      {me.paid > 0 ? <OwnPot view={view} me={me} stays={ready && !view.cardGone ? t('Still on the card') : t('Not paid back')} /> : <p class="note">{t('You did not pay in, so nothing comes back.')}</p>}
      {view.onCardAtEnd > 0 && <p class="note">{stays('{amount} is still on the card and cannot be paid out. With a real card you could go on paying with it.')}</p>}
      <div class="end">{!(story && view.chain === 'off') && <ReceiptLine receipt={view.receipts.find((r) => r.kind === 'back')} />}</div>
    </>;
  } else if (open && can.claim && (asked || mine) && notMe !== open.id && !first) {
    body = <>
      <div class="big">{say(open.cents)}</div>
      <p class="cap">{t('{what}, just now', { what: t(open.merchant) })}</p>
      <h2>{t('Who paid?')}</h2>
      <Pot view={view} me={me} names={story && view.fees > 0} />
      <div class="end">
        {button('claim', 'I did, for all of us', { do: 'claim', purchase: open.id, scope: 'everyone' })}
        {!story && (!lacks ? button('self', 'I did, just for me', { do: 'claim', purchase: open.id, scope: 'self' }, 'soft')
          : paying ? <button type="button" class="btn soft" disabled>{t('Your money is on its way')}</button>
          : lacks <= MAX_PAY - me.paid ? <button type="button" class="btn soft" onClick={() => setSheet('first')}>{t('Just for me: pay in {amount} first', { amount: short(lacks) })}</button>
          : <p class="note">{t('Your share is too small to take it just for yourself.')}</p>)}
        {!story && <button type="button" class="btn soft" onClick={() => setNotMe(open.id)}>{t('It was not me')}</button>}
      </div>
    </>;
  } else if (canAdd && (sheet === 'pay' || first || (!me.paid && !paying && !open && !later))) {
    body = <PaySheet view={view} me={me} start={first ? lacks : start} own={first ? open : undefined} compact={compact} story={story} busy={busy} hint={hint} onPay={(cents) => run('pay', { do: 'pay', cents })} onBack={!story && (me.paid || !compact || ready) ? () => { setSheet(null); setLater(true); } : undefined} />;
  } else if (sheet === 'shop') {
    body = <>
      <h2>{t('What are you paying for?')}</h2>
      <p class="cap">{compact ? t('Just pretend') : t('Just pretend. In real life you would hold your phone to the till.')}</p>
      <CardLine view={view} />
      <div class="end">
        {SHOPS.map((s) => <button type="button" key={s.merchant} class="btn soft wide" disabled={busy !== null || !can.shop} onClick={() => run(s.merchant, { do: 'shop', ...s })}><span>{t(s.merchant)}</span><span>{money(s.cents)}</span></button>)}
        {back}
      </div>
    </>;
  } else if (sheet === 'settle') {
    body = <>
      <h2>{ready ? t('Finish the trip') : t('Get the money back')}</h2>
      <ul class="people">{view.members.map((m) => <li key={m.id}><i style={seatStyle(m.seat)} /><span>{m.id === me.id ? t('You') : m.name}</span><b>{money(m.back)}</b></li>)}</ul>
      <p class="note">{view.back ? t('Everyone gets back what is left in the pot.') : t('Nothing is left in the pot.')}</p>
      {view.onCardAtEnd > 0 && <div class="line dark">
        {stays('{amount} stays on the card. You can still pay with it, but it cannot be paid out.')}
        {can.freeze && !view.lastDay && button('lastday', 'Use it up first', { do: 'lastday', on: true })}
      </div>}
      <div class="end">
        {button('settle', view.back ? t('Send {amount} back', { amount: money(view.back) }) : 'Close the trip', { do: 'settle' }, '', !can.settle)}
        {back}
      </div>
    </>;
  } else {
    body = <>
      <div class="big"><Amount cents={leftOf(view)} round={story} /></div>
      <p class="cap">{ready ? (view.pot || view.cardGone ? t('left for all of you') : t('left for all of you, all of it on the card')) : card.status === 'issuing' && !view.cardGone ? t('in the pot. The card is being made.') : paying ? t('in the pot. Your money is on its way.') : view.needed > 0 && !story ? t('in the pot. {amount} more and you get the card.', { amount: money(view.needed) }) : t('in the pot')}</p>
      {ready && can.freeze && !(story && !card.frozen) && <CardLine view={view} part={view.pot > 0} />}
      {ready && view.lastDay && !open && !story && <p class="cap">{t('Last day: the card is not topped up by itself any more.')}</p>}
      {checking ? <p class="line dark" role="status">{t('Checking the last payment')}</p>
        : open ? <AskLine open={open} quiet={story} onMe={() => { setMine(true); setNotMe(null); }} />
        : <LastLine view={view} me={me} say={say} story={story} button={button} />}
      <Pot view={view} me={me} names={story && view.fees > 0} />
      <div class="end">
        {story && hint === 'shop' && button('shop', 'Pay', { do: 'shop', ...SHOPS[0] })}
        {story && hint === 'freeze' && button('freeze', 'Freeze the card', { do: 'freeze', on: true })}
        {story && hint === 'settle' && button('settle', 'Finish', { do: 'settle' })}
        {!story && ready && <>
          {can.freeze && <div class="two">
            {button('freeze', card.frozen ? 'Unfreeze' : 'Freeze the card', { do: 'freeze', on: !card.frozen }, card.frozen ? '' : 'soft')}
            {!card.frozen && !open && <button type="button" class={`btn ${hint === 'shop' ? 'hint' : ''}`} disabled={!can.shop} onClick={() => setSheet('shop')}>{t('Pay')}</button>}
          </div>}
          {!(compact && open) && <div class="mini">
            {canAdd && <button type="button" onClick={() => setSheet('pay')}>{t('Pay in')}</button>}
            <button type="button" aria-pressed={view.lastDay} disabled={busy !== null || !can.lastday} onClick={() => run('lastday', { do: 'lastday', on: !view.lastDay })}>{t('Last day')}</button>
            <button type="button" class={hint === 'settle' ? 'hint' : ''} onClick={() => setSheet('settle')}>{t('Finish')}</button>
          </div>}
        </>}
        {!story && card.status === 'none' && !paying && canAdd && <button type="button" class="btn soft" onClick={() => setSheet('pay')}>{me.paid ? t('Pay in more') : t('Pay in')}</button>}
        {!story && !ready && can.settle && <button type="button" class="btn line" onClick={() => setSheet('settle')}>{t('Get the money back')}</button>}
      </div>
    </>;
  }
  return (
    <section class={`phone ${compact ? 'compact' : 'full'} ${card.frozen && !view.settled ? 'is-frozen' : ''}`} style={seatStyle(me.seat)} aria-label={t('{name}’s phone', { name: me.name })}>
      <div class="screen">
        <header><i /><strong>{me.name}</strong></header>
        {notice && <p class="line dark" role="status">{t(notice)}</p>}
        {body}
        {error && <p class="line error" role="alert">{error}</p>}
      </div>
    </section>
  );
}

/** Short form on the phones that did not pay. "Not me" leads back here, so it can be changed. */
const AskLine = ({ open, onMe, quiet }: { open: Purchase; onMe(): void; quiet?: boolean }) =>
  <div class="line ask" aria-live="polite"><p><b>{t(open.merchant)}</b><b>−{(quiet ? whole : short)(open.cents)}</b></p>{!quiet && <><span>{t('Was it you?')}</span><button type="button" onClick={onMe}>{t('It was me')}</button></>}</div>;

/** Why a purchase did not go through and, when the pot has the money, the way out of it. */
function TooMuch({ view, last, button }: { view: TripView; last: Purchase; button: MakeButton }) {
  const { card, can } = view;
  if (view.cardGone) return <>{t('Not paid')}</>;
  if (card.balance >= last.cents) return <>{t('Now there is enough on the card.')}{button('again', 'Pay now', { do: 'shop', merchant: last.merchant, cents: last.cents }, '', !can.shop || card.frozen)}</>;
  if (card.loading) return <>{t('The card is being topped up.')}</>;
  if (leftOf(view) < last.cents) return <>{t('Not paid: what you have left is not enough for that.')}</>;
  if (!view.missing) return <>{t('Not paid: only {amount} is on the card. Loading more starts at {least} and costs {percent}%. The pot is too small for that.', { amount: short(card.balance), least: short(MIN_LOAD), percent: LOAD_FEE_PERCENT })}</>;
  return <>{t('Not paid: only {amount} is on the card. The rest is safe in the pot. Loading more costs {fee}.', { amount: short(card.balance), fee: short(loadFee(view.missing)) })}{button('load', t('Load {amount} more', { amount: short(view.missing) }), { do: 'load', purchase: last.id }, '', !can.load)}</>;
}

function LastLine({ view, me, say, story, button }: { view: TripView; me: PublicMember; story?: boolean; say(cents: number): string; button: MakeButton }) {
  const last = view.purchases.at(-1);
  if (!last) return null;
  if (!last.approved) return <div class="line dark" aria-live="polite"><b>{t(last.merchant)} {say(last.cents)}</b><br />{last.reason === 'limit' ? <TooMuch view={view} last={last} button={button} /> : last.reason === 'frozen' ? t('Not paid: the card is frozen') : t('Not paid')}</div>;
  const who = view.members.find((m) => m.id === last.claimedBy);
  if (!who) return null;
  return <p class="line" aria-live="polite"><b>{t(last.merchant)} −{say(last.cents)}</b><br />{who.id === me.id ? (last.scope === 'self' ? t('Paid by you, just for you') : t('Paid by you, for everyone')) : last.scope === 'self' ? t('Paid by {name}, just for {name}', { name: who.name }) : t('Paid by {name}, for everyone', { name: who.name })}{!story && !view.lastDay && !view.cardGone && !view.card.frozen && view.pot >= loadCost(view.limit) && view.card.balance <= view.limit && <><br />{t('The card fills up to {amount} again by itself. Loading costs {percent}%.', { amount: short(view.limit), percent: LOAD_FEE_PERCENT })}</>}</p>;
}

function PaySheet({ view, me, start = view.suggested, own, compact, story, busy, hint, onPay, onBack }: { view: TripView; me: PublicMember; start?: number; /** The open purchase they are about to take for themselves. */ own?: Purchase; compact?: boolean; story?: boolean; busy: string | null; hint?: string | null; onPay(c: number): void; onBack?: () => void }) {
  const room = MAX_PAY - me.paid;
  const picks = [...new Set([5000, start, 15000])].filter((c) => c <= room).sort((a, b) => a - b);
  const [cents, setCents] = useState(start <= room ? start : picks[0] ?? STEP);
  // With nothing left, or never paid in: part of this goes to what was bought before.
  const sofar = !me.left && view.purchases.some((p) => p.approved && p.scope !== 'self' && p.id !== own?.id) ? partSoFar(view, leftOf(view) + (own?.cents ?? 0), me.id, cents) : 0;
  return <>
    <h2>{me.paid ? t('Pay in more') : t('How much do you pay in?')}</h2>
    {story ? <div class="big">{short(cents)}</div> : <div class="big stepper">
      <button type="button" aria-label={t('Ten dollars less')} disabled={cents <= STEP} onClick={() => setCents((c) => Math.max(STEP, c - STEP))}>−</button>
      <output>{short(cents)}</output>
      <button type="button" aria-label={t('Ten dollars more')} disabled={cents + STEP > room} onClick={() => setCents((c) => Math.min(room, c + STEP))}>+</button>
    </div>}
    {!compact && <div class="picks">{picks.map((c) => <button type="button" key={c} aria-pressed={c === cents} onClick={() => setCents(c)}>{short(c)}</button>)}</div>}
    <Pot view={view} me={me} draft={cents} />
    {sofar > 0 && <p class="note">{t('{amount} of this goes to what you have shared so far.', { amount: money(sofar) })}</p>}
    {!compact && <p class="note">{t('The card costs {card} once and {percent}% on what is loaded. You share that. What is left at the end comes back to you.', { card: money(CARD_PRICE), percent: LOAD_FEE_PERCENT })}</p>}
    <div class="end">
      <button type="button" class={`btn ${hint === 'pay' ? 'hint' : ''}`} disabled={busy !== null} onClick={() => onPay(cents)}>{busy === 'pay' ? t('One moment') : t(compact ? 'Pay in {amount}' : 'Pay in {amount} of test money', { amount: short(cents) })}</button>
      {onBack && <button type="button" class="btn line" onClick={onBack}>{me.paid ? t('Back') : t('Not now')}</button>}
    </div>
  </>;
}
