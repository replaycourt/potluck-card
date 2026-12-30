import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Action, Joined, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, createTrip, joinTrip, useTrip } from './api.ts';
import { CardFace, Qr } from './parts.tsx';
import { Phone } from './phone.tsx';

const CAST = ['Mia', 'Jonas', 'Ravi', 'Lou'];
const PUTS = [12000, 12000, 10000, 6000];

/** What the four phones show before a trip exists. */
const preview: TripView = {
  code: '', name: 'Lisbon', limit: 6000, suggested: 10000, pot: 0, fees: 0,
  members: CAST.map((name, seat) => ({ id: `seat${seat}`, name, seat, paid: 0, back: 0 })),
  card: { status: 'none', frozen: false, balance: 0, loading: 0 }, purchases: [], feed: [], receipts: [],
  lastDay: false, settled: false, settling: false, needed: 8190, onCardAtEnd: 0, back: 0, potAddress: null, engine: 'sandbox', chain: 'devnet',
};

class Stopped extends Error {}

export function Stage() {
  const [code, setCode] = useState<string | null>(null);
  const live = useTrip(code);
  const view = live.view && live.view.members.length >= 4 ? live.view : preview;
  const latest = useRef(view); latest.current = view;
  const cast = useRef<Promise<Joined[]> | null>(null);
  const round = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [caption, setCaption] = useState('Four friends, four phones, one virtual card.');
  const [hint, setHint] = useState<{ seat: number; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ensure = useCallback(() => {
    cast.current ??= (async () => {
      const trip = await createTrip({ name: 'Lisbon', limit: 6000, suggested: 10000 });
      const joined: Joined[] = [];
      for (const name of CAST) joined.push(await joinTrip(trip.code, name));
      setCode(trip.code);
      return joined;
    })().catch((e) => { cast.current = null; throw e; });
    return cast.current;
  }, []);

  const send = useCallback(async (seat: number, action: Action) => { const joined = await ensure(); await act(joined[seat], action); }, [ensure]);

  const stop = () => { round.current++; setPlaying(false); setHint(null); };
  const reset = () => { stop(); cast.current = null; setCode(null); setEnded(false); setError(null); setCaption('Four friends, four phones, one virtual card.'); };

  const play = async () => {
    reset();
    const mine = round.current;
    setPlaying(true);
    const check = () => { if (mine !== round.current) throw new Stopped(); };
    const pause = async (ms: number) => { await new Promise((r) => setTimeout(r, ms)); check(); };
    const until = async (ok: (v: TripView) => boolean, ms = 100_000) => { const end = Date.now() + ms; while (!ok(latest.current)) { if (Date.now() > end) throw new ApiFailure('SLOW', 'The test services are slow right now. Try again in a moment.'); await pause(80); } };
    /** Shows where the finger goes, then taps. */
    const tap = async (seat: number, key: string, action: Action) => { setHint({ seat, key }); await pause(900); await send(seat, action); check(); setHint(null); };
    try {
      setCaption('Everyone chips in from their own phone. No app, no sign-up.');
      await ensure(); check();
      await until((v) => v.code !== '');
      await pause(500);
      for (let i = 0; i < 4; i++) { setHint({ seat: i, key: 'pay' }); await pause(650); void send(i, { do: 'pay', cents: PUTS[i] }).catch(() => {}); }
      setHint(null);
      await until((v) => v.members.slice(0, 4).every((m) => m.paid > 0));
      setCaption('The pot becomes a virtual card. Only $60 is ever on it, the rest stays in the pot.');
      await until((v) => v.card.status === 'active');
      await pause(3200);
      setCaption('Ravi pays for dinner. All four phones see it at once.');
      await tap(2, 'shop', { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
      await until((v) => v.purchases.length === 1);
      await pause(3000);
      setCaption('One tap says who it was. Only then does the card refill.');
      await tap(2, 'claim', { do: 'claim', purchase: latest.current.purchases[0].id, scope: 'everyone' });
      await until((v) => v.card.balance === 6000);
      await pause(2600);
      setCaption('Something looks odd? Anyone can freeze the card.');
      await tap(3, 'freeze', { do: 'freeze', on: true });
      await pause(1800);
      setCaption('A frozen card pays nothing.');
      await send(0, { do: 'shop', merchant: 'Unknown shop', cents: 3900 }); check();
      await pause(3000);
      setCaption('Last day: the card stops refilling, so little is left on it.');
      await tap(3, 'freeze', { do: 'freeze', on: false });
      await send(3, { do: 'lastday', on: true }); check();
      await pause(900);
      await send(0, { do: 'shop', merchant: 'Boat trip', cents: 5400 }); check();
      await until((v) => v.purchases.length === 3);
      await pause(1500);
      await tap(0, 'claim', { do: 'claim', purchase: latest.current.purchases[2].id, scope: 'everyone' });
      await pause(1600);
      setCaption('Home again. What is left goes back to everyone, to the cent.');
      await tap(0, 'settle', { do: 'settle' });
      await until((v) => v.settled && !v.settling);
      setCaption('That was the whole trip. Now play it yourself.');
      setPlaying(false); setEnded(true);
    } catch (e) {
      if (e instanceof Stopped) return;
      setHint(null); setPlaying(false);
      setError(e instanceof ApiFailure ? e.message : 'The demo stopped. Try again.');
    }
  };
  useEffect(() => () => { round.current++; }, []);

  const byHand = (seat: number) => async (action: Action) => {
    if (playing) { stop(); setCaption('You took over. Tap any phone.'); }
    await send(seat, action);
  };
  const guests = view.members.slice(4);
  const url = code ? `${location.origin}/t/${code}` : null;

  return <>
    <section class="stage" aria-label="Demo with four phones">
      <div class="side">
        <h1>Everyone brings some&shy;thing.</h1>
        <p class="lead">One virtual card for the whole trip. Chip in from your own phone, see every purchase, get back what’s left.</p>
        <CardFace view={view.code ? view : null} name={view.name} />
        <p class="caption" aria-live="polite">{error ?? caption}</p>
        <div class="controls">
          {playing ? <button type="button" class="btn" onClick={() => { stop(); setCaption('Paused. Tap any phone to go on yourself.'); }}>Stop and try it yourself</button>
            : <button type="button" class="btn" onClick={play}>{ended ? 'Play the trip again' : 'Play the trip in 60 seconds'}</button>}
          {!playing && code && <button type="button" class="btn line" onClick={reset}>Start over</button>}
        </div>
      </div>
      <div class="phones">
        {view.members.slice(0, 4).map((m) => <Phone key={m.seat} view={view} me={m} send={byHand(m.seat)} hint={hint?.seat === m.seat ? hint.key : null} />)}
      </div>
    </section>
    <section class="fifth">
      {url ? <Qr text={url} /> : <div class="qr blank" aria-hidden="true" />}
      <div>
        <h2>{guests.length ? `${guests.map((g) => g.name).join(', ')} joined` : 'Be the fifth phone'}</h2>
        <p>{url ? <>Scan the code or open <a href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\//, '')}</a>. Your phone joins this trip, live.</> : 'Play the trip or tap a phone. Then a code appears here, and your own phone can join.'}</p>
        <p><a class="btn soft" href="/new">Start a trip of your own</a></p>
      </div>
    </section>
  </>;
}
