import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { Action, Joined, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, createTrip, joinTrip, useTrip } from './api.ts';
import { BACK, CAST, COSTS, DINNER, LIMIT, PUT } from '../../src/core/example.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { money, short, t, whole } from './i18n.ts';
import { CardFace, Pot, Qr, seatStyle } from './parts.tsx';
import { Phone } from './phone.tsx';


/** What the page shows before anybody has pressed anything: everyone has paid in, there is no card yet. */
const PAID_IN: TripView = {
  code: '', name: 'Lisbon trip', limit: LIMIT, suggested: PUT, pot: CAST.length * PUT, fees: 0,
  members: CAST.map((name, seat) => ({ id: `seat${seat}`, name, seat, paid: PUT, left: PUT, back: 0 })),
  card: { status: 'none', frozen: false, balance: 0, loading: 0 }, purchases: [], receipts: [],
  lastDay: false, settled: false, settling: false, notice: null, cardGone: false, checking: false, can: { pay: true, shop: true, claim: true, load: false, freeze: true, lastday: true, settle: true },
  needed: 0, missing: 0, onCardAtEnd: 0, back: 0, potAddress: null, engine: 'sandbox', chain: 'devnet',
};

class Stopped extends Error {}

export function Stage() {
  const [code, setCode] = useState<string | null>(null);
  const trip = useTrip(code);
  const live = trip.view && trip.view.members.length >= 4 ? trip.view : null;
  const latest = useRef(live); latest.current = live;
  const cast = useRef<Promise<Joined[]> | null>(null);
  const round = useRef(0);
  const row = useRef<HTMLDivElement>(null);
  const onNext = useRef<(() => void) | null>(null);
  const [step, setStep] = useState(0); // 0: no story
  const [canGoOn, setCanGoOn] = useState(false);
  const [ended, setEnded] = useState(false);
  const [starting, setStarting] = useState(false);
  const [shopper, setShopper] = useState<number | null>(null);
  const [focus, setFocus] = useState<number[] | null>(null); // whose phones the step is about
  const [hint, setHint] = useState<{ seat: number; key: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const telling = step > 0;

  const ensure = useCallback(() => {
    const mine = round.current;
    cast.current ??= (async () => {
      const made = await createTrip({ name: 'Lisbon trip', limit: LIMIT, suggested: PUT });
      const joined: Joined[] = [];
      for (const name of CAST) joined.push(await joinTrip(made.code, name));
      if (mine === round.current) setCode(made.code); // else somebody has started over meanwhile
      return joined;
    })().catch((e) => { cast.current = null; throw e; });
    return cast.current;
  }, []);

  const send = useCallback(async (seat: number, action: Action) => {
    const joined = await ensure();
    if (action.do === 'shop') setShopper(seat);
    await act(joined[seat], action);
  }, [ensure]);

  const calm = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' as const : 'smooth' as const);
  /** On a small screen the phones lie side by side: bring the one that matters into view. */
  const show = (seat: number) => {
    const box = row.current, phone = box?.children[seat] as HTMLElement | undefined;
    if (box && phone && box.scrollWidth > box.clientWidth) box.scrollTo({ left: phone.offsetLeft - (box.clientWidth - phone.offsetWidth) / 2, behavior: calm() });
  };
  const toPhones = () => row.current?.closest('.trip')!.scrollIntoView({ behavior: calm(), block: 'start' });

  const reset = () => { round.current++; onNext.current = null; setStep(0); setCanGoOn(false); setHint(null); setFocus(null); cast.current = null; setCode(null); setShopper(null); setEnded(false); setError(null); };

  const byYourself = async () => {
    reset(); setStarting(true);
    try { await ensure(); toPhones(); } catch (e) { setError(e instanceof ApiFailure ? e.message : t('That did not work. Try again.')); } finally { setStarting(false); }
  };

  /** Six steps. Each says one thing, does one thing, and waits until you have read it. */
  const STORY = [
    'Four friends go to Lisbon. First, everyone pays {put} into one pot.',
    'The pot becomes one card. That costs {cost}. All four have it on their phone.',
    'Ravi pays for dinner with it: {dinner}. All four see it at once.',
    'Ravi taps “I did, for all of us”. So all four share the dinner evenly.',
    'A phone is lost? Anyone can freeze the card. Then no payment goes through.',
    'Back home. Everyone gets back what is left of their money.',
  ];
  const tell = async () => {
    reset();
    const mine = round.current;
    const check = () => { if (mine !== round.current) throw new Stopped(); };
    const pause = async (ms: number) => { await new Promise((r) => setTimeout(r, ms)); check(); };
    const until = async (ok: (v: TripView) => boolean, ms = 100_000) => { const end = Date.now() + ms; while (!latest.current || !ok(latest.current)) { if (Date.now() > end) throw new ApiFailure('SLOW', t('The test services are slow right now. Try again in a moment.')); await pause(80); } };
    /** Shows where the finger goes, then taps. */
    const tap = async (seat: number, key: string, action: Action) => { show(seat); setHint({ seat, key }); await pause(1300); await send(seat, action); check(); setHint(null); };
    const scenes: (() => Promise<void>)[] = [
      async () => {
        await ensure(); check(); await until(() => true); await pause(900);
        for (let i = 0; i < 4; i++) { show(i); setHint({ seat: i, key: 'pay' }); await pause(800); void send(i, { do: 'pay', cents: PUT }).catch(() => {}); }
        setHint(null);
        await until((v) => v.members.slice(0, 4).every((m) => m.paid > 0));
      },
      async () => { await until((v) => v.card.status === 'active'); },
      async () => { setFocus([2]); await tap(2, 'shop', { do: 'shop', ...DINNER }); await until((v) => v.purchases.length === 1); setFocus(null); },
      async () => {
        setFocus([2]);
        await send(2, { do: 'lastday', on: true }); check(); // so that hardly anything stays on the card at the end
        await tap(2, 'claim', { do: 'claim', purchase: latest.current!.purchases[0].id, scope: 'everyone' });
        await until((v) => !!v.purchases[0].claimedBy); setFocus(null);
      },
      async () => { setFocus([3]); await tap(3, 'freeze', { do: 'freeze', on: true }); await pause(1200); await send(0, { do: 'shop', merchant: 'Unknown shop', cents: 3900 }); await until((v) => v.purchases.length === 2); setFocus(null); },
      async () => { setFocus([0]); await tap(0, 'settle', { do: 'settle' }); setFocus(null); await until((v) => v.settled && !v.settling); },
    ];
    try {
      for (const [i, scene] of scenes.entries()) {
        setStep(i + 1); setCanGoOn(false);
        if (!i) toPhones();
        await scene();
        setCanGoOn(true);
        await new Promise<void>((r) => { onNext.current = r; });
        check();
      }
      setStep(0); setEnded(true);
    } catch (e) {
      if (e instanceof Stopped) return;
      setHint(null); setFocus(null); setStep(0);
      setError(e instanceof ApiFailure ? e.message : t('That did not work. Try again.'));
    }
  };
  useEffect(() => () => { round.current++; }, []);

  // The card is made in the background as soon as there is enough money. The story tells one
  // thing after the other: in its first step there is only the pot.
  const seen: TripView | null = live && step === 1 ? { ...live, fees: 0, pot: live.members.reduce((s, m) => s + m.paid, 0), members: live.members.map((m) => ({ ...m, left: m.paid })), card: { status: 'none', frozen: false, balance: 0, loading: 0 }, notice: null } : live;
  const guests = live?.members.slice(4) ?? [];
  const url = code ? `${location.origin}/t/${code}` : null;
  const caption = error ?? (telling ? t(STORY[step - 1], { put: short(PUT), cost: whole(COSTS), dinner: short(DINNER.cents) }) : ended ? t('That is all. Now try it yourself.') : live ? t('Your turn. Tap any phone.') : t('Four phones, one pot. Tap one to try it.'));
  const link = url && <a href={url} target="_blank" rel="noreferrer">{url.replace(/^https?:\/\//, '')}</a>;
  const [before, after] = t('Scan the code or open {link}. Then you are part of this group.').split('{link}');

  return <>
    <section class="hero" aria-label="Potluck Card">
      <div class="say">
        <h1>{t('One card for the whole trip.')}</h1>
        <p class="lead">{t('Nobody pays for everyone and runs after the money. You all pay in first, pay with the same card on the trip, and get back what is left in the pot.')}</p>
        <div class="go">
          <button type="button" class="btn play" onClick={tell} disabled={starting}>{ended ? t('Show it again') : t('Show me how it works')}</button>
          <button type="button" class="btn plain" onClick={byYourself} disabled={starting}>{starting ? t('One moment') : t('Try it yourself')}</button>
        </div>
      </div>
      <ol class="three">
        <li><h2>{t('Before')}</h2><p>{t('Everyone pays into one pot.')}</p><div class="pic"><Pot view={PAID_IN} /></div></li>
        <li><h2>{t('On the trip')}</h2><p>{t('You all pay with one card. Everyone sees each payment.')}</p><div class="pic"><CardFace view={PAID_IN} plain /><p class="slip"><b>{t(DINNER.merchant)}</b><b>{short(DINNER.cents)}</b><span>{t('Paid by {name}, for everyone', { name: CAST[2] })}</span></p></div></li>
        <li><h2>{t('Afterwards')}</h2><p>{t('What is left in the pot goes back to everyone.')}</p><div class="pic"><ul class="homeward">{CAST.map((name, seat) => <li key={seat} style={seatStyle(seat)}><b>{name}</b><span>{t('gets back')}</span><strong>{money(BACK[seat])}</strong></li>)}</ul></div></li>
      </ol>
      <p class="price">{t('In this example it costs {cost}: {card} for the card and {percent}% for loading {limit} onto it.', { cost: money(COSTS), card: money(CARD_PRICE), percent: LOAD_FEE_PERCENT, limit: short(LIMIT) })}</p>
    </section>
    <section class="trip" aria-label={t('Four phones')}>
      <div class="aside">
        <div class="words" aria-live="polite">
          {telling && <p class="count">{t('Step {n} of {all}', { n: step, all: STORY.length })}</p>}
          <p class="caption">{caption}</p>
        </div>
        {live && step !== 1 && <div class={`beside ${step === 2 ? 'look' : ''}`}><CardFace view={live} plain={telling || ended} /></div>}
        <div class="steer">
          {telling ? <>
            <button type="button" class="btn next" disabled={!canGoOn} onClick={() => onNext.current?.()}>{!canGoOn ? t('One moment') : step < STORY.length ? t('Next') : t('Done')}</button>
            <button type="button" class="btn line" onClick={reset}>{t('End the demo')}</button>
          </> : ended ? <button type="button" class="btn next" onClick={byYourself} disabled={starting}>{t('Try it yourself')}</button>
            : live && <button type="button" class="btn soft" onClick={byYourself} disabled={starting}>{t('Start over')}</button>}
        </div>
      </div>
      <div class={`phones ${(code || starting) && !telling && !ended ? 'yours' : ''}`} ref={row}>
        {CAST.map((name, seat) => (
          <figure key={seat} class={`${live && !(telling && canGoOn) ? '' : 'example'} ${focus && !focus.includes(seat) ? 'dim' : ''}`} onClick={telling ? () => { if (canGoOn) onNext.current?.(); } : live || starting ? undefined : byYourself}>
            <figcaption>{t('{name}’s phone', { name })}</figcaption>
            <div {...(live && !telling ? {} : { inert: true })}>
              {live ? <Phone key={telling || ended ? 'story' : 'yours'} compact story={telling || ended} view={seen!} me={seen!.members[seat]} start={PUT} asked={shopper === seat} send={(a) => send(seat, a)} hint={hint?.seat === seat ? hint.key : null} />
                : <Phone key="picture" compact story view={PAID_IN} me={PAID_IN.members[seat]} send={async () => {}} />}
            </div>
          </figure>
        ))}
      </div>
    </section>
    <section class="fifth">
      {url && <Qr text={url} />}
      <div>
        <h2>{guests.length ? t('{names} joined', { names: guests.map((g) => g.name).join(', ') }) : t('Join with your own phone')}</h2>
        {live?.engine === 'local' && <p>{t('This trip runs with our own copy of the card service.')}</p>}
        <p>{url ? <>{before}{link}{after}</> : t('Tap “Try it yourself”. Then a code appears here for your phone.')}</p>
        {live?.potAddress && live.chain === 'devnet' && <p><a href={`https://explorer.solana.com/address/${live.potAddress}?cluster=devnet`} target="_blank" rel="noreferrer">{t('See this pot on the test network (Solana devnet)')}</a></p>}
        <p><a class="btn soft" href="/new">{t('Start a trip of your own')}</a></p>
      </div>
    </section>
  </>;
}
