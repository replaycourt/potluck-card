import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { MAX_PAY, type Purchase } from '../../src/core/ledger.ts';
import type { Action, PublicMember, Receipt, TripView } from '../../src/core/protocol.ts';
import { ApiFailure, money, short } from './api.ts';
import { Amount, CardLine, leftOf, OwnPot, Pot, seatStyle } from './parts.tsx';

export const SHOPS = [{ merchant: 'Tasca Azul', cents: 4820 }, { merchant: 'Tram tickets', cents: 1240 }, { merchant: 'Surf lesson', cents: 8500 }];
const STEP = 1000; // ten dollars
const link = (r?: Receipt) => r?.signature ? `https://explorer.solana.com/tx/${r.signature}?cluster=devnet` : null;

function ReceiptLine({ receipt }: { receipt?: Receipt }) {
  if (!receipt) return <span class="receipt">The pot was empty at the end</span>;
  if (receipt.signature === 'preview') return <span class="receipt">With a receipt for everyone</span>;
  const url = link(receipt);
  if (url) return <a class="receipt" href={url} target="_blank" rel="noreferrer">Receipt on Solana devnet</a>;
  return <span class="receipt">{receipt.state === 'sending' ? 'Sending on Solana devnet' : 'Not on chain: test network unavailable'}</span>;
}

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
}

/** One person's screen. The same component runs on a real phone and four times on the stage. */
export function Phone({ view, me, send, hint, start, compact, asked }: PhoneProps) {
  const [sheet, setSheet] = useState<'pay' | 'shop' | 'settle' | null>(null);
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
  useEffect(() => { if (open) setSheet(null); else setMine(false); }, [open?.id]);

  const latest = view.purchases.at(-1);
  // Declined, or given up after checking because it never arrived: there is nothing to ask.
  const wasChecking = useRef(false);
  useEffect(() => {
    if ((latest && !latest.approved) || (wasChecking.current && !checking && !open)) setMine(false);
    wasChecking.current = checking;
  }, [checking, latest?.id]);

  const run = async (key: string, action: Action) => {
    setBusy(key); setError(null);
    const from = sheet;
    if (action.do === 'shop') { setMine(true); setNotMe(null); }
    try { await send(action); setSheet((now) => (now === from ? null : now)); } // not one that was opened meanwhile
    catch (e) { setError(e instanceof ApiFailure ? e.message : 'Something went wrong. Try again.'); if (action.do === 'shop') setMine(false); } finally { setBusy(null); }
  };
  const button = (key: string, label: string, action: Action, look = '', off = false) =>
    <button type="button" class={`btn ${look} ${hint === key ? 'hint' : ''}`} disabled={busy !== null || off} onClick={() => run(key, action)}>{busy === key ? 'One moment' : label}</button>;
  const back = <button type="button" class="btn line" onClick={() => setSheet(null)}>Back</button>;

  let body: ComponentChildren;
  if (view.settled) {
    body = <>
      <div class="big"><Amount cents={me.back} /></div>
      <p class="cap">{view.settling ? 'on its way back to you' : 'back to you'}</p>
      {me.paid > 0 ? <OwnPot me={me} /> : <p class="note">You did not pay in, so nothing comes back.</p>}
      {view.onCardAtEnd > 0 && <p class="note">{money(view.onCardAtEnd)} is still on the card. It is not refilled any more.</p>}
      <div class="end"><ReceiptLine receipt={view.receipts.find((r) => r.kind === 'back')} /></div>
    </>;
  } else if (open && can.claim && (asked || mine) && notMe !== open.id) {
    body = <>
      <div class="big">{money(open.cents)}</div>
      <p class="cap">{open.merchant}, just now</p>
      <h2>Who was it?</h2>
      <Pot view={view} me={me} />
      <div class="end">
        {button('claim', 'Me, for everyone', { do: 'claim', purchase: open.id, scope: 'everyone' })}
        {button('self', 'Me, just for me', { do: 'claim', purchase: open.id, scope: 'self' }, 'soft')}
        <button type="button" class="btn soft" onClick={() => setNotMe(open.id)}>Not me</button>
      </div>
    </>;
  } else if (canAdd && (sheet === 'pay' || (!me.paid && !paying && !open && !later))) {
    body = <PaySheet view={view} me={me} start={start} compact={compact} busy={busy} hint={hint} onPay={(cents) => run('pay', { do: 'pay', cents })} onBack={me.paid || !compact || ready ? () => { setSheet(null); setLater(true); } : undefined} />;
  } else if (sheet === 'shop') {
    body = <>
      <h2>Pay at a shop</h2>
      <p class="cap">{compact ? 'Test purchases' : 'Test purchases. In real life you would hold your phone to the till.'}</p>
      <CardLine view={view} />
      <div class="end">
        {SHOPS.map((s) => <button type="button" key={s.merchant} class="btn soft wide" disabled={busy !== null || !can.shop} onClick={() => run(s.merchant, { do: 'shop', ...s })}><span>{s.merchant}</span><span>{money(s.cents)}</span></button>)}
        {back}
      </div>
    </>;
  } else if (sheet === 'settle') {
    body = <>
      <h2>{ready ? 'Settle the trip' : 'Get the money back'}</h2>
      <ul class="people">{view.members.map((m) => <li key={m.id}><i style={seatStyle(m.seat)} /><span>{m.id === me.id ? 'You' : m.name}</span><b>{money(m.back)}</b></li>)}</ul>
      <p class="note">{view.back ? 'Everyone gets back what they paid in, minus their share.' : 'The pot is empty, so nothing goes back.'}{view.onCardAtEnd > 0 && ` The ${money(view.onCardAtEnd)} on the card cannot be paid back.${ready && !view.lastDay ? ' To use it up first, go back and tap “Last day”: then the card is not refilled any more.' : ''}`}</p>
      <div class="end">
        {button('settle', view.back ? `Send ${money(view.back)} back` : 'Close the trip', { do: 'settle' }, '', !can.settle)}
        {back}
      </div>
    </>;
  } else {
    body = <>
      <div class="big"><Amount cents={leftOf(view)} /></div>
      <p class="cap">{ready ? 'left for the group' : card.status === 'issuing' ? 'in the pot. The card is being made.' : paying ? 'in the pot. Your part is on its way.' : view.needed > 0 ? `in the pot, ${money(view.needed)} to go` : 'in the pot'}</p>
      {ready && <CardLine view={view} />}
      {ready && view.lastDay && !open && <p class="cap">Last day: the card is not refilled any more.</p>}
      {checking ? <p class="line dark" role="status">Checking the last purchase</p>
        : open ? <AskLine open={open} onMe={() => { setMine(true); setNotMe(null); }} />
        : <LastLine view={view} me={me} />}
      <Pot view={view} me={me} />
      <div class="end">
        {ready && <>
          {can.freeze && <div class="two">
            {button('freeze', card.frozen ? 'Unfreeze' : 'Freeze', { do: 'freeze', on: !card.frozen }, card.frozen ? '' : 'soft')}
            {!card.frozen && !open && <button type="button" class={`btn ${hint === 'shop' ? 'hint' : ''}`} disabled={!can.shop} onClick={() => setSheet('shop')}>Pay</button>}
          </div>}
          {!(compact && open) && <div class="mini">
            {canAdd && <button type="button" onClick={() => setSheet('pay')}>Add</button>}
            <button type="button" aria-pressed={view.lastDay} disabled={busy !== null || !can.lastday} onClick={() => run('lastday', { do: 'lastday', on: !view.lastDay })}>Last day</button>
            <button type="button" class={hint === 'settle' ? 'hint' : ''} onClick={() => setSheet('settle')}>Settle</button>
          </div>}
        </>}
        {card.status === 'none' && !paying && canAdd && <button type="button" class="btn soft" onClick={() => setSheet('pay')}>{me.paid ? 'Add more' : 'Chip in'}</button>}
        {!ready && can.settle && <button type="button" class="btn line" onClick={() => setSheet('settle')}>Get the money back</button>}
      </div>
    </>;
  }
  return (
    <section class={`phone ${compact ? 'compact' : 'full'} ${card.frozen && !view.settled ? 'is-frozen' : ''}`} style={seatStyle(me.seat)} aria-label={`${me.name}’s phone`}>
      <div class="screen">
        <header><i /><strong>{me.name}</strong></header>
        {notice && <p class="line dark" role="status">{notice}</p>}
        {body}
        {error && <p class="line error" role="alert">{error}</p>}
      </div>
    </section>
  );
}

/** Short form on the phones that did not pay. "Not me" leads back here, so it can be changed. */
const AskLine = ({ open, onMe }: { open: Purchase; onMe(): void }) =>
  <div class="line ask" aria-live="polite"><p><b>{open.merchant}</b><b>−{money(open.cents)}</b></p><span>Was it you?</span><button type="button" onClick={onMe}>It was me</button></div>;

function LastLine({ view, me }: { view: TripView; me: PublicMember }) {
  const last = view.purchases.at(-1);
  if (!last) return null;
  if (!last.approved) return <p class="line dark" aria-live="polite"><b>{last.merchant} {money(last.cents)}</b><br />{last.reason === 'frozen' ? 'Declined, the card is frozen' : last.reason === 'limit' ? 'Declined, more than the card carries' : 'Declined'}</p>;
  const who = view.members.find((m) => m.id === last.claimedBy);
  if (!who) return null;
  return <p class="line" aria-live="polite"><b>{last.merchant} −{money(last.cents)}</b><br />{who.id === me.id ? 'You' : who.name}, {last.scope === 'self' ? 'own purchase' : 'for everyone'}</p>;
}

function PaySheet({ view, me, start = view.suggested, compact, busy, hint, onPay, onBack }: { view: TripView; me: PublicMember; start?: number; compact?: boolean; busy: string | null; hint?: string | null; onPay(c: number): void; onBack?: () => void }) {
  const room = MAX_PAY - me.paid;
  const picks = [...new Set([5000, start, 15000])].filter((c) => c <= room).sort((a, b) => a - b);
  const [cents, setCents] = useState(start <= room ? start : picks[0] ?? STEP);
  return <>
    <h2>{me.paid ? 'Add money' : 'Chip in'}</h2>
    <div class="big stepper">
      <button type="button" aria-label="Ten dollars less" disabled={cents <= STEP} onClick={() => setCents((c) => Math.max(STEP, c - STEP))}>−</button>
      <output>{short(cents)}</output>
      <button type="button" aria-label="Ten dollars more" disabled={cents + STEP > room} onClick={() => setCents((c) => Math.min(room, c + STEP))}>+</button>
    </div>
    {!compact && <div class="picks">{picks.map((c) => <button type="button" key={c} aria-pressed={c === cents} onClick={() => setCents(c)}>{short(c)}</button>)}</div>}
    <Pot view={view} me={me} draft={cents} />
    {!compact && <p class="note">The card costs $20.10 once and 3% on what is loaded, shared by what each of you pays in. The rest comes back.</p>}
    <div class="end">
      <button type="button" class={`btn ${hint === 'pay' ? 'hint' : ''}`} disabled={busy !== null} onClick={() => onPay(cents)}>{busy === 'pay' ? 'One moment' : compact ? `Pay ${short(cents)}` : `Pay ${short(cents)} in test money`}</button>
      {onBack && <button type="button" class="btn line" onClick={onBack}>{me.paid ? 'Back' : 'Not now'}</button>}
    </div>
  </>;
}
