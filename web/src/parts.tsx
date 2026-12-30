import { useEffect, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import type { TripView } from '../../src/core/protocol.ts';
import { money } from './api.ts';

export const SEATS = ['#FF7D1F', '#FF9BCB', '#C5F041', '#7CC8FF', '#FFD84A', '#6FE3B4', '#C3A6FF', '#FF8F80', '#5FD4D6', '#F2C894', '#9BD770', '#F58FD0'];
export const seatColor = (seat: number) => SEATS[seat % SEATS.length];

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
      const k = Math.min(1, (t - t0) / 550), eased = 1 - (1 - k) ** 3;
      from.current = Math.round(start + (cents - start) * eased);
      setShown(from.current);
      if (k < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [cents]);
  return <span class="amount">{money(shown)}</span>;
}

// Where each person's disc sits on the card, in percent of its width and height.
const SPOTS = [[17, 74], [52, 10], [66, 80], [92, 28], [36, 46], [80, 54], [4, 22], [48, 100], [70, 30], [30, 104], [100, 86], [24, 6]];

/**
 * The card is made of what everyone put in: each disc grows with that person's share.
 * Before a trip exists, `preview` holds the amounts it would be made of.
 */
export function CardFace({ view, name, preview = [] }: { view: TripView | null; name: string; preview?: number[] }) {
  const card = view?.card;
  const parts = view ? view.members.map((m) => ({ seat: m.seat, paid: m.paid })) : preview.map((paid, seat) => ({ seat, paid }));
  const paid = parts.reduce((s, m) => s + m.paid, 0);
  const state = !card || card.status === 'none' ? 'empty' : card.status === 'issuing' ? 'making' : card.frozen ? 'frozen' : 'on';
  return (
    <div class={`card ${state}`} role="img" aria-label={`Virtual card for ${name}, ${state === 'on' || state === 'frozen' ? `${money(card!.balance)} on it${state === 'frozen' ? ', frozen' : ''}` : 'not ready yet'}`}>
      {parts.map((m) => {
        const [x, y] = SPOTS[m.seat % SPOTS.length];
        const size = paid && m.paid ? 22 + 62 * Math.sqrt(m.paid / paid) : 0;
        return <i key={m.seat} style={{ left: `${x}%`, top: `${y}%`, width: `${size}%`, background: seatColor(m.seat) }} />;
      })}
      <b class="card-name">{name}</b>
      <b class="card-sum">{state === 'on' || state === 'frozen' ? <Amount cents={card!.balance} /> : state === 'making' ? 'Making it' : view ? 'No card yet' : 'Your card'}</b>
      <b class="card-end">{state === 'frozen' ? 'Frozen' : card?.last4 ?? ''}</b>
    </div>
  );
}

export function Qr({ text }: { text: string }) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  return <svg class="qr" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="QR code with the link to this trip"><rect x="-2" y="-2" width={n + 4} height={n + 4} fill="#fff" /><path d={d} fill="#19124D" /></svg>;
}
