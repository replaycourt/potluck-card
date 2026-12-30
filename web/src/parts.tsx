import { useEffect, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import type { PublicMember, TripView } from '../../src/core/protocol.ts';
import { money, short } from './api.ts';

/** One colour per person, with the text colour that reads on it. */
const LIGHT = '#fff', INK = '#10302B';
export const SEATS: [string, string][] = [
  ['#8C2451', LIGHT], ['#F26B4C', INK], ['#F0B429', INK], ['#86B86B', INK], ['#2F5D8C', LIGHT], ['#F3A9B5', INK],
  ['#26706E', LIGHT], ['#E2C9A1', INK], ['#5B4A8A', LIGHT], ['#C9D36A', INK], ['#A3461F', LIGHT], ['#9CC9D6', INK],
];
export const seatStyle = (seat: number) => { const [bg, fg] = SEATS[seat % SEATS.length]; return { '--seat': bg, '--on-seat': fg }; };

/** Counts from the old amount to the new one, so a change is seen as a change. */
export function Amount({ cents }: { cents: number }) {
  const [shown, setShown] = useState(cents);
  const from = useRef(cents);
  useEffect(() => {
    if (from.current === cents) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) { from.current = cents; setShown(cents); return; }
    const start = from.current, t0 = performance.now();
    let id = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 600), eased = 1 - (1 - k) ** 3;
      from.current = Math.round(start + (cents - start) * eased);
      setShown(from.current);
      if (k < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [cents]);
  return <span class="amount">{money(shown)}</span>;
}

export const freezerOf = (v: TripView) => v.members.find((m) => m.id === v.card.frozenBy);
/** What the group still has: exactly what the layers add up to. */
export const leftOf = (v: TripView) => v.members.reduce((s, m) => s + m.left, 0);

interface PotProps {
  view: TripView;
  /** Whose phone this is on; that layer is marked "You". */
  me?: PublicMember;
  /** An amount someone is about to pay in. */
  draft?: number;
}

/**
 * The pot: a glass with one layer per person. Heights are money, on one scale: layers are what
 * is left, the empty strips above them what is gone, and the whole glass what was paid in.
 */
export function Pot({ view, me, draft = 0 }: PotProps) {
  const layers = view.members;
  const paid = view.members.reduce((s, m) => s + m.paid, 0);
  const bought = view.purchases.filter((p) => p.approved);
  const last = bought.at(-1);
  const before = bought.slice(0, -1).reduce((s, p) => s + p.cents, 0);
  const waiting = view.card.status === 'none' && !view.settled;
  const room = waiting ? Math.max(0, Math.max(1, view.members.length) * view.suggested - paid - draft) : 0;
  const absent = waiting && !draft ? view.members.filter((m) => !m.paid) : [];
  // After settling the layers stay as pale traces: this is what went back to whom.
  const size = (m: PublicMember) => (view.settled ? m.back : m.left);
  const text = view.settled ? `The pot is empty. ${layers.map((m) => `${money(m.back)} went back to ${m.name}`).join(', ')}.` : `${money(leftOf(view))} left. ${layers.filter((m) => m.left > 0).map((m) => `${m.id === me?.id ? 'You' : m.name} ${money(m.left)}`).join(', ')}.`;
  return (
    <div class="pot" role="img" aria-label={text}><div class="pot-in">
      {layers.map((m) => (
        <div key={m.id} class={`layer ${m.id === me?.id ? 'own' : ''} ${size(m) > 0 ? '' : 'none'} ${view.settled ? 'went' : ''}`} style={{ ...seatStyle(m.seat), flexGrow: size(m) }}>
          <span><b>{m.id === me?.id ? 'You' : m.name}</b><em>{view.settled ? '−' : ''}{short(size(m))}</em></span>
        </div>
      ))}
      {draft > 0 && me && <div key="draft" class="layer own draft" style={{ ...seatStyle(me.seat), flexGrow: draft }}><span><b>{me.paid ? 'More' : 'You'}</b><em>{short(draft)}</em></span></div>}
      {last && <div key={last.id} class={`gone ${last.claimedBy ? '' : 'new'}`} style={{ flexGrow: last.cents }}><span><b>{last.merchant}</b><em>−{money(last.cents)}</em></span></div>}
      {before > 0 && <div key="before" class="gone" style={{ flexGrow: before }}><span><b>{bought.length > 2 ? 'Earlier' : bought[0].merchant}</b><em>−{money(before)}</em></span></div>}
      {view.fees > 0 && <div key="fees" class="gone" style={{ flexGrow: view.fees }}><span><b>Costs</b><em>−{money(view.fees)}</em></span></div>}
      {view.settled && view.onCardAtEnd > 0 && <div key="stays" class="gone" style={{ flexGrow: view.onCardAtEnd }}><span><b>Still on the card</b><em>−{money(view.onCardAtEnd)}</em></span></div>}
      {room > 0 && <div key="room" class="gone room" style={{ flexGrow: room }}><span><b>{absent.length ? `${absent.map((m) => m.id === me?.id ? 'You' : m.name).join(', ')}: not yet` : ''}</b></span></div>}
    </div></div>
  );
}

/** At the end, on one phone: the own money only. What was used, and what comes back. */
export function OwnPot({ me }: { me: PublicMember }) {
  return (
    <div class="pot" role="img" aria-label={`You paid in ${money(me.paid)}, your share was ${money(me.paid - me.back)}, ${money(me.back)} comes back.`}><div class="pot-in">
      <div class="layer own" style={{ ...seatStyle(me.seat), flexGrow: me.back }}><span><b>Back to you</b><em>{money(me.back)}</em></span></div>
      <div class="gone" style={{ flexGrow: me.paid - me.back }}><span><b>Your share</b><em>−{money(me.paid - me.back)}</em></span></div>
    </div></div>
  );
}

const cardState = (v: TripView) => v.card.status === 'none' ? 'empty' : v.card.status === 'issuing' ? 'making' : v.card.frozen ? 'frozen' : 'on';

/** The virtual card, filled from the same layers up to the small amount it carries. */
export function CardFace({ view }: { view: TripView }) {
  const { card } = view, state = cardState(view), by = freezerOf(view);
  const live = state === 'on' || state === 'frozen';
  const says = state === 'frozen' ? (by ? `Frozen by ${by.name}` : 'Frozen') : state === 'on' ? (card.loading > 0 ? 'Refilling' : 'Virtual card') : state === 'making' ? 'Being made' : '';
  return (
    <div class={`card ${state}`} role="img" aria-label={`Virtual card for ${view.name}. ${live ? `${money(card.balance)} on it. ` : ''}${says}.`}>
      <div class="card-row"><b>{view.name}</b><Waves /></div>
      <div class="card-sum">{live ? <Amount cents={card.balance} /> : state === 'making' ? 'One moment' : 'No card yet'}</div>
      <MiniLayers view={view} />
      <div class="card-row"><span>{card.last4 ? `•••• ${card.last4}` : 'Virtual card'}</span><span class="says">{says}</span></div>
    </div>
  );
}

function MiniLayers({ view }: { view: TripView }) {
  const share = view.card.status === 'active' ? Math.min(1, view.card.balance / view.limit) : 0;
  return <div class="card-fill"><div style={{ '--level': share }}>{view.members.map((m) => <i key={m.id} style={{ ...seatStyle(m.seat), flexGrow: m.paid }} />)}</div></div>;
}

/** The card as one line on a phone. */
export function CardLine({ view }: { view: TripView }) {
  const by = freezerOf(view), { card } = view;
  return (
    <div class={`card-line ${card.frozen ? 'frozen' : ''}`}>
      <span class="tiny-card" aria-hidden="true"><MiniLayers view={view} /></span>
      <span>{card.frozen ? `Frozen${by ? ` by ${by.name}` : ''}` : <><b>{money(card.balance)}</b> {card.loading > 0 ? 'on it, refilling' : 'on the card'}</>}</span>
    </div>
  );
}

const Waves = () => <svg class="waves" viewBox="0 0 18 22" aria-hidden="true"><path d="M2 8a7 7 0 0 1 0 6M6.500 5a12 12 0 0 1 0 12M11 2a18 18 0 0 1 0 18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /></svg>;

export function Qr({ text }: { text: string }) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg class="qr" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="QR code with the link to this trip"><rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" /><path d={d} fill={INK} /></svg>;
}

export const Mark = () => <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 4v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V4" fill="#fff" /><path d="M5 11h22v5H5z" fill="#F0B429" /><path d="M5 16h22v6H5z" fill="#F26B4C" /><path d="M5 22h22v1a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5z" fill="#8C2451" /><path d="M5 4v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V4" fill="none" stroke={INK} stroke-width="3" stroke-linecap="round" /></svg>;
