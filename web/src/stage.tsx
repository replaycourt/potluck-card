import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Action, Joined, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, createTrip, joinTrip, money, short, useTrip } from './api.ts';
import { Amount, CardFace, leftOf, Pot, Qr } from './parts.tsx';
import { Phone } from './phone.tsx';

const CAST = ['Mia', 'Jonas', 'Ravi', 'Lou'];
const PUTS = [12000, 12000, 10000, 6000];
const HELLO = 'One trip on four phones.';

/** One trip at four moments: what the page shows before anybody has pressed anything. */
const moment = (paid: number[], left: number[], over: Partial<TripView>, back = left): TripView => ({
  code: '', name: 'Lisbon trip', limit: 6000, suggested: 10000, pot: 0, fees: 0,
  members: CAST.map((name, seat) => ({ id: `seat${seat}`, name, seat, paid: paid[seat], left: left[seat], back: back[seat] })),
  card: { status: 'none', frozen: false, balance: 0, loading: 0 }, purchases: [], receipts: [],
  lastDay: false, settled: false, settling: false, notice: null, checking: false, can: { pay: true, shop: true, claim: true, freeze: true, lastday: true, settle: true }, needed: 8190, onCardAtEnd: 0, back: 0, potAddress: null, engine: 'sandbox', chain: 'devnet', ...over,
});
const card = (balance: number) => ({ status: 'active' as const, frozen: false, balance, loading: 0, last4: '4242' });
const FULL = moment(PUTS, [11343, 11343, 9453, 5671], { pot: 31810, fees: 2190, needed: 0, card: card(6000) });
const SCENES: { title: string; view: TripView; asked?: boolean }[] = [
  { title: 'Chip in', view: moment([0, 12000, 10000, 6000], [0, 11061, 9218, 5531], { pot: 19810, fees: 2190, needed: 0, card: card(6000) }) },
  { title: 'See who is in', view: FULL },
  { title: 'Say who paid', asked: true, view: moment(PUTS, [9897, 9897, 8248, 4948], { pot: 31810, fees: 2190, needed: 0, card: card(1180), purchases: [{ id: 'p1', merchant: 'Tasca Azul', cents: 4820, approved: true }] }) },
  { title: 'Get back the rest', view: moment(PUTS, [0, 0, 0, 0], { settled: true, back: 26845, fees: 2335, onCardAtEnd: 600, needed: 0, card: card(600), receipts: [{ id: 'r1', kind: 'back', state: 'confirmed', cents: 26845, signature: 'preview' }] }, [8054, 8053, 6711, 4027]) },
];

class Stopped extends Error {}

export function Stage() {
  const [code, setCode] = useState<string | null>(null);
  const trip = useTrip(code);
  const live = trip.view && trip.view.members.length >= 4 ? trip.view : null;
  const latest = useRef(live); latest.current = live;
  const cast = useRef<Promise<Joined[]> | null>(null);
  const round = useRef(0);
  const row = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const [ended, setEnded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [shopper, setShopper] = useState<number | null>(null);
  const [caption, setCaption] = useState(HELLO);
  const [hint, setHint] = useState<{ seat: number; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ensure = useCallback(() => {
    cast.current ??= (async () => {
      const t = await createTrip({ name: 'Lisbon trip', limit: 6000, suggested: 10000 });
      const joined: Joined[] = [];
      for (const name of CAST) joined.push(await joinTrip(t.code, name));
      setCode(t.code);
      return joined;
    })().catch((e) => { cast.current = null; throw e; });
    return cast.current;
  }, []);

  const send = useCallback(async (seat: number, action: Action) => {
    const joined = await ensure();
    if (action.do === 'shop') setShopper(seat);
    await act(joined[seat], action);
  }, [ensure]);

  /** On a small screen the phones lie side by side: bring the one that matters into view. */
  const show = (seat: number) => {
    const box = row.current, phone = box?.children[seat] as HTMLElement | undefined;
    if (box && phone && box.scrollWidth > box.clientWidth) box.scrollTo({ left: phone.offsetLeft - (box.clientWidth - phone.offsetWidth) / 2, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };
  const toPhones = () => row.current?.closest('.trip')!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });

  const stop = () => { round.current++; setPlaying(false); setHint(null); };
  const reset = () => { stop(); cast.current = null; setCode(null); setShopper(null); setEnded(false); setError(null); setCaption(HELLO); };

  const takeOver = async () => {
    if (playing) { stop(); setCaption('Your turn. Tap any phone.'); return; }
    reset(); setStarting(true);
    try { await ensure(); setCaption('Your turn. Tap any phone.'); toPhones(); } catch (e) { setError(e instanceof ApiFailure ? e.message : 'That did not work. Try again.'); } finally { setStarting(false); }
  };

  const play = async () => {
    reset();
    const mine = round.current;
    setPlaying(true); toPhones();
    const check = () => { if (mine !== round.current) throw new Stopped(); };
    const pause = async (ms: number) => { await new Promise((r) => setTimeout(r, ms)); check(); };
    const now = () => latest.current!;
    const until = async (ok: (v: TripView) => boolean, ms = 100_000) => { const end = Date.now() + ms; while (!latest.current || !ok(latest.current)) { if (Date.now() > end) throw new ApiFailure('SLOW', 'The test services are slow right now. Try again in a moment.'); await pause(80); } };
    /** Shows where the finger goes, then taps. */
    const tap = async (seat: number, key: string, action: Action) => { show(seat); setHint({ seat, key }); await pause(900); await send(seat, action); check(); setHint(null); };
    try {
      setCaption('Everyone chips in from their own phone. No app, no sign-up.');
      await ensure(); check();
      await until(() => true);
      await pause(500);
      for (let i = 0; i < 4; i++) { show(i); setHint({ seat: i, key: 'pay' }); await pause(650); void send(i, { do: 'pay', cents: PUTS[i] }).catch(() => {}); }
      setHint(null);
      await until((v) => v.members.slice(0, 4).every((m) => m.paid > 0));
      setCaption('The pot becomes a virtual card. Only $60 is on it, the rest stays in the pot.');
      await until((v) => v.card.status === 'active');
      await pause(3200);
      setCaption('Ravi pays for dinner. Every phone sees it, every layer gets thinner.');
      await tap(2, 'shop', { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
      await until((v) => v.purchases.length === 1);
      await pause(3000);
      setCaption('One tap says who it was. Only then does the card refill.');
      await tap(2, 'claim', { do: 'claim', purchase: now().purchases[0].id, scope: 'everyone' });
      await until((v) => v.card.balance === 6000);
      await pause(2600);
      setCaption('Something looks odd? Anyone can freeze the card.');
      await tap(3, 'freeze', { do: 'freeze', on: true });
      await pause(1800);
      setCaption('A frozen card pays nothing.');
      await send(0, { do: 'shop', merchant: 'Unknown shop', cents: 3900 }); check();
      show(0);
      await pause(3000);
      setCaption('Last day: the card stops refilling, so little is left on it.');
      await tap(3, 'freeze', { do: 'freeze', on: false });
      await send(3, { do: 'lastday', on: true }); check();
      await pause(900);
      show(0);
      await send(0, { do: 'shop', merchant: 'Boat trip', cents: 5400 }); check();
      await until((v) => v.purchases.length === 3);
      await pause(1500);
      await tap(0, 'claim', { do: 'claim', purchase: now().purchases[2].id, scope: 'everyone' });
      await pause(1600);
      setCaption('Home again. What is left goes back to everyone, to the cent.');
      await tap(0, 'settle', { do: 'settle' });
      await until((v) => v.settled && !v.settling);
      setCaption('That was the whole trip. Now try it yourself.');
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
  const big = live ?? FULL;
  const guests = live?.members.slice(4) ?? [];
  const url = code ? `${location.origin}/t/${code}` : null;

  return <>
    <section class="hero" aria-label="Potluck Card">
      <div class="say">
        <h1>Everyone brings something.</h1>
        <p class="lead">One virtual card for the whole trip, filled by all of you.</p>
        <div class="go">
          <button type="button" class="btn play" onClick={playing ? takeOver : play} disabled={starting}>{playing ? 'Stop and try it yourself' : ended ? 'Watch the trip again' : 'Watch a trip in 60 seconds'}</button>
          {!playing && <button type="button" class="btn plain" onClick={live ? reset : takeOver} disabled={starting}>{live ? 'Start over' : starting ? 'One moment' : 'Try it yourself'}</button>}
        </div>
        <ul class="terms">
          <li><b>$21.90 costs:</b> $20.10 for the card, 3% to load it</li>
          <li><b>$60 at most</b> on the card, you decide</li>
          <li><b>Anyone</b> in the group can freeze it</li>
        </ul>
      </div>
      <div class="show">
        <Pot view={big} />
        <p class="total"><strong><Amount cents={big.settled ? big.back : leftOf(big)} /></strong>{big.settled ? 'went back to everyone' : big.members.every((m) => !m.paid) ? 'in the pot so far' : <>left of the {short(big.members.reduce((s, m) => s + m.paid, 0))} paid in</>}</p>
        <div class="on-card">
          <CardFace view={big} />
          {big.card.status === 'active' && !big.settled && <p><b>{money(big.card.balance + big.card.loading)} of it</b> is on the card. It refills once someone says who paid.</p>}
        </div>
      </div>
    </section>
    <section class="trip" aria-label="Demo with four phones">
      <div class="aside">
        <p class="caption" aria-live="polite">{error ?? caption}</p>
        {live && <button type="button" class="btn soft" onClick={playing ? takeOver : ended ? play : reset}>{playing ? 'Stop and try it yourself' : ended ? 'Watch it again' : 'Start over'}</button>}
        {live && <div class="beside"><CardFace view={live} /></div>}
      </div>
      <div class="phones" ref={row}>
        {CAST.map((name, seat) => {
          const scene = SCENES[seat];
          return <figure key={seat} class={live ? '' : 'example'} onClick={live || starting ? undefined : takeOver}>
            <figcaption>{live ? `${name}’s phone` : <><b>{seat + 1}</b> {scene.title}</>}</figcaption>
            <div {...(live ? {} : { inert: true })}>
            {live ? <Phone key="live" compact view={live} me={live.members[seat]} start={PUTS[seat]} asked={shopper === seat} send={byHand(seat)} hint={hint?.seat === seat ? hint.key : null} />
              : <Phone key="scene" compact view={scene.view} me={scene.view.members[seat]} start={PUTS[seat]} asked={scene.asked} send={async () => {}} />}
            </div>
          </figure>;
        })}
      </div>
    </section>
    <section class="fifth">
      {url && <Qr text={url} />}
      <div>
        <h2>{guests.length ? `${guests.map((g) => g.name).join(', ')} joined` : 'Be the fifth phone'}</h2>
        <p>{url ? <>Scan the code or open <a href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\//, '')}</a>. Your phone joins this trip, live.</> : 'Once the trip runs, a code appears here and your own phone can join.'}</p>
        {live?.potAddress && live.chain === 'devnet' && <p><a href={`https://explorer.solana.com/address/${live.potAddress}?cluster=devnet`} target="_blank" rel="noreferrer">See this trip’s pot on Solana devnet</a></p>}
        <p><a class="btn soft" href="/new">Start a trip of your own</a></p>
      </div>
    </section>
  </>;
}
