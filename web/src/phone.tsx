import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Action, PublicMember, Receipt, TripView } from '../../src/core/protocol.ts';
import { ApiFailure, money, short } from './api.ts';
import { Amount, seatColor } from './parts.tsx';

export const SHOPS = [{ merchant: 'Tasca Azul', cents: 4820 }, { merchant: 'Tram tickets', cents: 1240 }, { merchant: 'Surf lesson', cents: 8500 }];
const link = (r?: Receipt) => r?.signature ? `https://explorer.solana.com/tx/${r.signature}?cluster=devnet` : null;

export function ReceiptLine({ receipt }: { receipt?: Receipt }) {
  if (!receipt) return null;
  const url = link(receipt);
  if (url) return <a class="receipt" href={url} target="_blank" rel="noreferrer">Receipt on Solana devnet</a>;
  return <span class="receipt">{receipt.state === 'sending' ? 'Sending on Solana devnet' : 'Not on chain: test network unavailable'}</span>;
}

export interface PhoneProps { view: TripView; me: PublicMember; send(action: Action): Promise<unknown>; hint?: string | null; invite?: ComponentChildren; /** The amount the phone suggests first. */ start?: number }

/** One person's screen. The same component runs on a real phone and four times on the stage. */
export function Phone({ view, me, send, hint, invite, start }: PhoneProps) {
  const [sheet, setSheet] = useState<'pay' | 'shop' | 'settle' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const card = view.card;
  const ready = card.status === 'active';
  const open = ready && !view.settled ? view.purchases.find((p) => p.approved && !p.claimedBy) : undefined;
  const [skipped, setSkipped] = useState<string | null>(null);
  const paying = view.receipts.some((r) => r.kind === 'pay' && r.member === me.id && r.state === 'sending');
  useEffect(() => { if (view.settled) setSheet(null); }, [view.settled]);
  useEffect(() => { if (open) setSheet(null); }, [open?.id]);

  const run = async (key: string, action: Action) => {
    setBusy(key); setError(null);
    try { await send(action); setSheet(null); } catch (e) { setError(e instanceof ApiFailure ? e.message : 'Something went wrong. Try again.'); } finally { setBusy(null); }
  };
  const button = (key: string, label: string, action: Action, look = '') =>
    <button type="button" class={`btn ${look} ${hint === key ? 'hint' : ''}`} disabled={busy !== null} onClick={() => run(key, action)}>{busy === key ? 'One moment' : label}</button>;

  let body: ComponentChildren;
  if (view.settled) {
    const receipt = view.receipts.find((r) => r.kind === 'back');
    const spent = view.purchases.reduce((s, p) => s + (p.approved ? p.cents : 0), 0);
    body = <>
      <div class="big"><Amount cents={me.back} /></div>
      <p class="cap">{view.settling ? 'on its way back to you' : 'back to you'}</p>
      <dl class="sum">
        <div><dt>You paid in</dt><dd>{money(me.paid)}</dd></div>
        <div><dt>The group spent</dt><dd>{money(spent)}</dd></div>
        <div><dt>Card and loading</dt><dd>{money(view.fees)}</dd></div>
        {view.onCardAtEnd > 0 && <div><dt>Still on the card</dt><dd>{money(view.onCardAtEnd)}</dd></div>}
      </dl>
      <div class="end">{receipt ? <ReceiptLine receipt={receipt} /> : <span class="receipt">The pot was empty at the end</span>}</div>
    </>;
  } else if (open && skipped !== open.id) {
    body = <>
      <div class="big">{money(open.cents)}</div>
      <p class="cap">{open.merchant}, just now</p>
      <h2>Who was it?</h2>
      <p class="cap">The card refills once someone says so.</p>
      <div class="end">
        {button('claim', 'Me, for everyone', { do: 'claim', purchase: open.id, scope: 'everyone' })}
        {button('self', 'Me, just for me', { do: 'claim', purchase: open.id, scope: 'self' }, 'soft')}
        <button type="button" class="btn soft" onClick={() => setSkipped(open.id)}>Not me</button>
      </div>
    </>;
  } else if (sheet === 'pay' || (!me.paid && !paying)) {
    body = <PaySheet view={view} me={me} start={start} busy={busy} hint={hint} onPay={(cents) => run('pay', { do: 'pay', cents })} onBack={me.paid ? () => setSheet(null) : undefined} />;
  } else if (sheet === 'shop') {
    body = <>
      <h2>Pay with the card</h2>
      <p class="cap">Test purchases. In real life you would hold your phone to the till.</p>
      <div class="end">
        {SHOPS.map((s) => <button type="button" key={s.merchant} class="btn soft wide" disabled={busy !== null} onClick={() => run(s.merchant, { do: 'shop', ...s })}><span>{s.merchant}</span><span>{money(s.cents)}</span></button>)}
        <button type="button" class="btn line" onClick={() => setSheet(null)}>Back</button>
      </div>
    </>;
  } else if (sheet === 'settle') {
    body = <>
      <h2>Settle the trip</h2>
      <p class="cap">{view.back ? 'Everyone gets their part of the pot. The card stops for good.' : 'The pot is empty, so nothing goes back. The card stops for good.'}</p>
      <ul class="people">{view.members.map((m) => <Person key={m.id} m={m} me={me} amount={money(m.back)} />)}</ul>
      {card.balance > 0 && <p class="note">{money(card.balance)} stays on the card and cannot come back. Turn on “Last day” to spend it down first.</p>}
      <div class="end">
        {button('settle', view.back ? `Send ${money(view.back)} back` : 'Close the trip', { do: 'settle' })}
        <button type="button" class="btn line" onClick={() => setSheet(null)}>Back</button>
      </div>
    </>;
  } else {
    const last = view.purchases.at(-1);
    const claimer = last?.claimedBy && view.members.find((m) => m.id === last.claimedBy);
    body = <>
      <div class="big"><Amount cents={view.pot} /></div>
      <p class="cap">{ready ? <>in the pot, {money(card.balance)} on the card{card.loading > 0 ? ', refilling' : ''}</> : card.status === 'issuing' ? 'in the pot. Your card is being made.' : paying ? 'in the pot. Your part is on its way.' : view.needed > 0 ? `in the pot, ${money(view.needed)} to go for the card` : 'in the pot'}</p>
      <ul class="people">{view.members.map((m) => <Person key={m.id} m={m} me={me} amount={m.paid ? short(m.paid) : 'not yet'} />)}</ul>
      {last && <p class={`last ${last.approved ? '' : 'no'}`} aria-live="polite"><b>{last.merchant} {money(last.cents)}</b><br />{last.approved ? claimer ? `${claimer.id === me.id ? 'You' : claimer.name}, ${last.scope === 'self' ? 'own purchase' : 'for everyone'}` : 'Waiting for someone to say it was them' : last.reason === 'frozen' ? 'Declined: the card is frozen' : last.reason === 'limit' ? 'Declined: more than the card carries' : 'Declined'}</p>}
      {!ready && invite}
      <div class="end">
        {ready && <>
          {button('freeze', card.frozen ? 'Unfreeze the card' : 'Freeze the card', { do: 'freeze', on: !card.frozen }, card.frozen ? '' : 'soft')}
          {!card.frozen && <button type="button" class={`btn ${hint === 'shop' ? 'hint' : ''}`} onClick={() => setSheet('shop')}>Pay at a shop</button>}
          <div class="mini">
            <button type="button" onClick={() => setSheet('pay')}>Add</button>
            <button type="button" aria-pressed={view.lastDay} disabled={busy !== null} onClick={() => run('lastday', { do: 'lastday', on: !view.lastDay })}>Last day</button>
            <button type="button" class={hint === 'settle' ? 'hint' : ''} onClick={() => setSheet('settle')}>Settle</button>
          </div>
        </>}
        {!ready && !paying && card.status === 'none' && <button type="button" class="btn soft" onClick={() => setSheet('pay')}>Add more</button>}
      </div>
    </>;
  }
  return (
    <section class={`phone ${card.frozen && !view.settled ? 'is-frozen' : ''}`} style={{ '--seat': seatColor(me.seat) }} aria-label={`${me.name}’s phone`}>
      <header><strong>{me.name}</strong>{card.frozen && !view.settled && <span>Card frozen</span>}</header>
      {body}
      {error && <p class="error" role="alert">{error}</p>}
    </section>
  );
}

const Person = ({ m, me, amount }: { m: PublicMember; me: PublicMember; amount: string }) =>
  <li><i style={{ background: seatColor(m.seat) }} /><span>{m.id === me.id ? 'You' : m.name}</span><b>{amount}</b></li>;

function PaySheet({ view, me, start = view.suggested, busy, hint, onPay, onBack }: { view: TripView; me: PublicMember; start?: number; busy: string | null; hint?: string | null; onPay(c: number): void; onBack?: () => void }) {
  const picks = [...new Set([5000, start, 15000])].filter((c) => c + me.paid <= 50_000).sort((a, b) => a - b);
  const [cents, setCents] = useState(start + me.paid <= 50_000 ? start : picks[0] ?? 1000);
  return <>
    <h2>{me.paid ? 'Add money' : 'Chip in'}</h2>
    <div class="big stepper">
      <button type="button" aria-label="Ten dollars less" disabled={cents <= 1000} onClick={() => setCents((c) => Math.max(1000, c - 1000))}>−</button>
      <output>{short(cents)}</output>
      <button type="button" aria-label="Ten dollars more" disabled={cents + me.paid >= 50_000} onClick={() => setCents((c) => Math.min(50_000 - me.paid, c + 1000))}>+</button>
    </div>
    <div class="picks">{picks.map((c) => <button type="button" key={c} aria-pressed={c === cents} onClick={() => setCents(c)}>{short(c)}</button>)}</div>
    <p class="note">The card costs $20.10 once and 3% on what is loaded, shared by what each of you pays in. The rest comes back.</p>
    <div class="end">
      <button type="button" class={`btn ${hint === 'pay' ? 'hint' : ''}`} disabled={busy !== null} onClick={() => onPay(cents)}>{busy === 'pay' ? 'One moment' : `Pay ${short(cents)} in test money`}</button>
      {onBack && <button type="button" class="btn line" onClick={onBack}>Back</button>}
    </div>
  </>;
}
