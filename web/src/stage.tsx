import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { BACK, BUS, COSTS, EACH, FAMILIES, HOTEL, SPENT, COMPANIONS, TRIP } from '../../src/core/example.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT, loadFee, ownCard } from '../../src/core/ledger.ts';
import type { Action, Entry, PublicMember, TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, companionLink, familyLink, startDemo, useTrip, type Demo, type PageView } from './api.ts';
import { list, of, t, usd } from './i18n.ts';
import { afterwards, Amount, BackGroups, named, cardNews, Coming, CompanionInvite, FamilyInvite, leftover, List, PCard, Pot, Tally, useBefore } from './parts.tsx';
import { CheckBill, Latest } from './check.tsx';
import { Companion, OtherCard, Problem, Settle, useSend } from './phone.tsx';
import { backGroups, unsentBack } from './reading.ts';
import { secondSelf } from './self.ts';

/** Ms Weber and Mr Klein, in the language of the page. */
const NAMES = COMPANIONS.map((name) => t(name));
const nobody = (name: string, seat: number): PublicMember => ({ id: `g${seat}`, name, seat, paid: 0, goes: true, left: 0, back: 0, keeps: 0, lost: 0 });
/** What the story shows before anybody has tapped: both companions, nobody has paid in, and nothing was asked of the server. */
const PICTURE: PageView = {
  code: '', name: t(TRIP), suggested: EACH, everyonePays: false, demo: true, members: NAMES.map(nobody), pot: 0, fees: 0, cards: [], purchases: [], entries: [], receipts: [],
  settled: false, settling: false, notice: null, can: { pay: false, take: false, settle: false, seed: false }, needed: 0, back: 0, bank: false, potAddress: null, engine: 'sandbox', chain: 'devnet',
};

// ---- the story ---------------------------------------------------------------------

interface Step {
  h: string; p: string; go: string;
  /** On whose phone this is tapped: the name stands before the text of the button, and that phone shows it too. */
  on?: 0 | 1;
  /** What the tap really does, and how one sees that it is done. */
  do?: Action; done?(view: TripView): boolean;
}
const fee = (bill: { cents: number }) => usd(loadFee(bill.cents));
const cardOf = (v: TripView, who: 0 | 1) => { const m = v.members.find((x) => x.name === NAMES[who]); return m && ownCard(v, m.id); };
const hasCard = (who: 0 | 1) => (v: TripView) => !!cardOf(v, who);
const loaded = (who: 0 | 1, bill: { cents: number }) => (v: TripView) => (cardOf(v, who)?.balance ?? 0) >= bill.cents;
const paid = (who: 0 | 1) => (v: TripView) => v.purchases.some((p) => p.approved && p.card === cardOf(v, who)?.id);

const TAKE = t('I take a card'), PAY = t('Pay now');
const STEPS: Step[] = [
  { h: t('Class 7b is going to the sea.'), p: t('Everything the trip costs is paid from one shared pot: accommodation, bus, food and outings. For that, each of the {n} families scans a QR code and pays in {each} on their own phone. So nobody has to lay out money and run after it later.', { n: FAMILIES, each: usd(EACH) }), go: t('All families pay in'), done: (v) => v.pot > 0 },
  { h: t('{amount} is in the pot now.', { amount: usd(FAMILIES * EACH) }), p: t('Ms Weber and Mr Klein go along. Only they can take a card to pay with. A card costs {card} once, paid from the pot. Ms Weber goes first.', { card: usd(CARD_PRICE) }), go: TAKE, on: 0, do: { do: 'take' }, done: hasCard(0) },
  { h: t('Ms Weber has a card now.'), p: t('It is digital, on her phone, not made of plastic. The card service Vibed makes it when the first money goes onto it.'), go: t('Next: the accommodation') },
  { h: t('The accommodation costs {amount}.', { amount: usd(HOTEL.cents) }), p: t('Meals are included. Ms Weber types in the amount and fetches {amount} from the pot onto her card. The card service takes {percent}% for that, so {fee}, also from the pot.', { amount: usd(HOTEL.cents), percent: LOAD_FEE_PERCENT, fee: fee(HOTEL) }), go: t('Fetch {amount} onto the card', { amount: usd(HOTEL.cents) }), on: 0, do: { do: 'load', cents: HOTEL.cents }, done: loaded(0, HOTEL) },
  { h: t('There is {amount} on Ms Weber’s card now.', { amount: usd(HOTEL.cents) }), p: t('She holds her phone to the card terminal at the youth hostel.'), go: PAY, on: 0, do: { do: 'shop', ...HOTEL }, done: paid(0) },
  { h: t('The accommodation is paid.'), p: t('Ms Weber’s card is empty again. All families see the payment on their phones at once. Tap “Check it yourself” beside it, and your browser looks for the proof.'), go: t('Next: Mr Klein is at the bus') },
  { h: t('Mr Klein is still outside at the bus.'), p: t('He wants to pay for the bus without waiting for Ms Weber. So he takes a card too, another {card} from the pot.', { card: usd(CARD_PRICE) }), go: TAKE, on: 1, do: { do: 'take' }, done: hasCard(1) },
  { h: t('The bus costs {amount}.', { amount: usd(BUS.cents) }), p: t('Mr Klein does the same as Ms Weber: he fetches {amount} from the pot onto his card. The fee is {fee} here.', { amount: usd(BUS.cents), fee: fee(BUS) }), go: t('Fetch {amount} onto the card', { amount: usd(BUS.cents) }), on: 1, do: { do: 'load', cents: BUS.cents }, done: loaded(1, BUS) },
  { h: t('There is {amount} on Mr Klein’s card now.', { amount: usd(BUS.cents) }), p: t('He holds his phone to the card terminal in the bus.'), go: PAY, on: 1, do: { do: 'shop', ...BUS }, done: paid(1) },
  { h: t('The bus is paid.'), p: t('Both have paid from the same pot. An outing or ice cream for everyone works just the same. The families see every payment.'), go: t('Close the pot and pay back the rest'), do: { do: 'settle' }, done: (v) => v.settled },
  { h: t('Every family gets {amount} back.', { amount: usd(BACK) }), p: t('Of their {each}, every family has spent {trip} on accommodation and bus, and {costs} on the two cards and the fees.', { each: usd(EACH), trip: usd(SPENT), costs: usd(COSTS) }), go: '' },
];
const LAST = STEPS.length - 1;
/** Where each of the two is at with their bill: the step before the money is fetched. */
const BILLS = [{ at: 3, ...HOTEL, where: t('Youth hostel') }, { at: 7, ...BUS, where: t('Bus company') }] as const;

const FLIGHT = 900; // how long money is seen on its way from the pot to a card

/** How much of the window the head covers, which stays at its top. */
const covered = () => document.querySelector<HTMLElement>('.site-header')?.offsetHeight ?? 0;

/** The scene of the story: the pot, both companions and the families, with the real server behind it. */
export function Stage() {
  const [mode, setMode] = useState<'story' | 'free'>('story');
  const [demo, setDemo] = useState<Demo | null>(null), [round, setRound] = useState(0);
  const { view, gone, online } = useTrip(demo?.code ?? null);
  const now = demo && view?.code === demo.code ? view : PICTURE;
  // A trip that is ready only after somebody has gone on to something else belongs to nobody any more.
  const current = useRef(round), keep = (d: Demo) => { if (current.current === round) setDemo(d); };
  const again = (to: 'story' | 'free') => { setDemo(null); setMode(to); setRound(current.current = round + 1); if (stage.current!.getBoundingClientRect().top < covered()) stage.current!.scrollIntoView(); };
  const stage = useRef<HTMLElement>(null);
  return <section class="stage" ref={stage} aria-label={t('How it works')}>
    <Latest.Provider value={demo ? now : null}>{mode === 'story' ? <Story key={round} demo={demo} setDemo={keep} view={now} gone={gone} onFree={() => again('free')} onAgain={() => again('story')} />
      : <Free key={round} demo={demo} setDemo={keep} view={now} gone={gone} onStory={() => again('story')} onAgain={() => again('free')} />}</Latest.Provider>
    {demo && !online && <p class="offline" role="status">{t('No connection. Trying again.')}</p>}
    {demo && view?.engine === 'local' && <p class="aside">{t('The cards in this pot are played by our own server right now. The card service has none for it.')}</p>}
    {demo && view?.chain === 'off' && <p class="aside">{t('The test network is not part of it right now. No transfers are sent.')}</p>}
    {demo && view && unsentBack(view) !== 'none' && <p class="aside">{unsentBack(view) === 'all' ? t('The test network did not answer at the end. The way back was not really sent.') : t('The test network did not always answer at the end. A part of the way back was not really sent.')}</p>}
    {demo && view?.potAddress && view.chain === 'devnet' && <p class="aside"><a href={`https://explorer.solana.com/address/${view.potAddress}?cluster=devnet`} target="_blank" rel="noreferrer">{t('For experts: see this pot on the test network (Solana devnet)')}</a></p>}
  </section>;
}

interface Part { demo: Demo | null; setDemo(d: Demo): void; view: PageView; gone: boolean; onAgain(): void }
const failure = (e: unknown) => (e instanceof ApiFailure ? e.message : t('Something went wrong. Try again.'));

function Story({ demo, setDemo, view, gone, onFree, onAgain }: Part & { onFree(): void }) {
  const [n, setN] = useState(0), [furthest, setFurthest] = useState(0);
  const [asked, setAsked] = useState(false), [busy, setBusy] = useState(false), [note, setNote] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const shots = useRef<PageView[]>([]), pot = useRef<HTMLDivElement>(null), cards = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const [flight, setFlight] = useState<{ text: string; from: DOMRect; to: DOMRect; held: PageView } | null>(null), [landing, setLanding] = useState(false);
  // On most screens text and scene fit only without what stands above them: the story takes the place it needs.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { const box = top.current?.parentElement?.getBoundingClientRect(); if (n && box && (box.top < covered() || box.bottom > innerHeight)) top.current!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' }); }, [n]);
  const live = n === furthest, step = STEPS[n], end = n === LAST;
  // Kept for "Back": the step as its text tells it, so nothing of what its button does.
  if (live && !flight && !asked && !step.done?.(view)) shots.current[n] = view;
  const shown = flight ? flight.held : live ? view : shots.current[n];
  let k = n - 1;
  while (k > 0 && JSON.stringify(shots.current[k]?.entries) === JSON.stringify(shown.entries)) k--;
  const before: Entry[] | undefined = n ? shots.current[k]?.entries : undefined;

  // The step is over when the trip really is where the next one begins, not when a timer says so.
  const there = live && asked && !flight && !!step.done?.(view);
  useEffect(() => { if (there) { setAsked(false); setSlow(false); setNote(null); sends.forEach((s) => s.clear()); setN(n + 1); setFurthest(n + 1); } }, [there]);
  const waiting = live && asked && !there;
  useEffect(() => { setSlow(false); if (!waiting) return; const id = setTimeout(() => setSlow(true), 12_000); return () => clearTimeout(id); }, [waiting, n]);
  useEffect(() => { if (gone) { setAsked(false); setNote(t('This pot does not exist any more.')); } }, [gone]);

  const fly = (who: 0 | 1, cents: number) => {
    if (!pot.current || !cards[who].current || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setLanding(false); setFlight({ text: usd(cents), from: pot.current.getBoundingClientRect(), to: cards[who].current.getBoundingClientRect(), held: view });
    requestAnimationFrame(() => requestAnimationFrame(() => setLanding(true)));
    setTimeout(() => setFlight(null), FLIGHT);
  };
  const go = async () => {
    setNote(null); sends.forEach((s) => s.clear());
    if (!live) { setN(n + 1); return; }
    if (!step.done || step.done(view)) { setN(n + 1); setFurthest(n + 1); return; } // done already: only the answer got lost
    setAsked(true); setBusy(true);
    try {
      if (!demo) setDemo(await startDemo());
      else { if (step.do!.do === 'load') fly(step.on!, (step.do as { cents: number }).cents); await act(demo.who[step.on ?? 0], step.do!); }
    } catch (e) { setAsked(false); setNote(failure(e)); } finally { setBusy(false); }
  };
  const blocked = step.on !== undefined && live ? cardOf(view, step.on) : undefined, stop = !!blocked?.frozen;
  // After an answer that failed, or money that came back, the button is there again.
  const mine = step.on === undefined ? undefined : cardOf(view, step.on), moving = live && !!mine && (mine.loading > 0 || mine.checking);
  const paying = !!demo && n === 0 && (!view.entries.length); // the families' money is on its way into the pot
  const stuck = live && !gone && !mine && (step.do?.do === 'load' || step.do?.do === 'shop');
  const off = live && (busy || !!flight || moving || stop || paying || gone || stuck);
  const sends = [useSend((a) => act(demo!.who[0], a)), useSend((a) => act(demo!.who[1], a))], wrong = stuck ? t('This card is gone, and what was on it too. The pot is still there.') : note ?? sends[0].error ?? sends[1].error;
  // The button is always at hand, the words are not: when something went wrong or has to be done first, they come into the window.
  const heed = wrong ?? (blocked?.frozen && step.on !== undefined ? 'frozen' : null);
  useEffect(() => { const box = top.current?.getBoundingClientRect(); if (heed && box && (box.top < covered() || box.top > innerHeight * 0.7)) top.current!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [heed]);

  const phone = (who: 0 | 1) => {
    const me = shown.members.find((m) => m.name === NAMES[who])!, other = (1 - who) as 0 | 1, own = cardOf(shown, who), theirs = cardOf(shown, other), bill = BILLS[who], turn = step.on === who;
    return <section key={who} class={`box phone1 ${n === 0 ? 'off' : ''} ${turn ? 'turn' : ''}`} aria-label={t('{of} phone', { of: of(me.name) })}>
      <h2>{t('{of} phone', { of: of(me.name) })}</h2>
      {own ? <PCard view={shown} card={own} title={t('{of} card', { of: of(me.name) })} box={cards[who]} /> : <div class="none">{t('No card yet')}</div>}
      <ul class="feed">
        {n === bill.at && <li class="fresh"><b>{t('Bill: {amount}', { amount: usd(bill.cents) })}</b>{bill.where}</li>}
        {n === bill.at + 1 && (own?.frozen ? <li><b>{t('The card is frozen')}</b>{t('Nobody can pay with it.')}</li> : <li class="fresh"><b>{t('Hold the phone to the card terminal')}</b></li>)}
        {n === bill.at + 2 && <li class="fresh"><b>{t('Paid: {amount}', { amount: usd(bill.cents) })}</b>{t('for the whole class')}{own && <CheckBill view={shown} card={own} />}</li>}
        {end && <li><b>{t('Everything is settled')}</b>{shown.settling ? t('What was left is on its way back to the families.') : t('What was left is back with the families.')}</li>}
        {own?.notice && !end && <li>{t(own.notice)}</li>}
      </ul>
      {live && theirs && !end && demo && theirs.can.freeze && <OtherCard view={view} me={me} card={theirs} on={sends[who]} brief />}
      {turn ? <button type="button" class={`btn ${asked || busy || moving ? 'big' : 'soft'}`} onClick={go} disabled={off}>{step.go}</button>
        : n > 0 && !end && !own && <button type="button" class="btn soft" onClick={() => setNote(t('That would work too. In this story Ms Weber goes first, and Mr Klein has his turn later.'))}>{TAKE}</button>}
    </section>;
  };
  // The one button that goes on stands in the same place at every step. On whose phone it is tapped stands before it, and there it lights up.
  const [near, setNear] = useState(false);
  // On a phone that button lies at the lower edge of the window for as long as the story is in it.
  useEffect(() => { const eye = new IntersectionObserver((seen) => setNear(seen.at(-1)!.isIntersecting), { rootMargin: '-45% 0px -35% 0px' }); eye.observe(top.current!.closest('.stage')!); return () => eye.disconnect(); }, []);
  const says = paying ? t('The families are paying in') : moving && step.do?.do === 'load' ? t('The money is on its way') : busy ? t('One moment') : step.on === undefined ? step.go : `${NAMES[step.on]}: ${step.go}`;
  return <>
    <div class="tell" ref={top}>
      <div aria-live="polite"><small>{t('How it works: {n} of {all}', { n: n + 1, all: STEPS.length })}</small><h2>{step.h}</h2><p>{wrong ?? (slow && (busy || moving || paying) ? t('The test service is slow right now. It goes on by itself.') : step.p)}</p></div>
      <div class={`go1 ${near ? 'near' : ''}`}>
        {gone || stuck ? <button type="button" class="btn big main hint" onClick={onAgain}>{t('Once more from the start')}</button>
          : end ? <><button type="button" class="btn big main hint" onClick={onFree}>{t('Try it yourself')}</button><button type="button" class="btn line below" onClick={onAgain}>{t('Once more from the start')}</button></>
          : <>
            <button type="button" class={`btn big main ${off ? '' : 'hint'}`} onClick={go} disabled={off}>{says}</button>
            {stop && step.on !== undefined && <p class="point">{t('{of} card is frozen. To go on, unfreeze it on {other} phone.', { of: of(NAMES[step.on]), other: of(NAMES[1 - step.on]) })}</p>}
            {n > 0 && <button type="button" class="btn line" disabled={busy || waiting || !!flight} onClick={() => { setNote(null); sends.forEach((s) => s.clear()); setN(n - 1); }}>{t('Back')}</button>}
          </>}
      </div>
    </div>
    <Scene view={shown} before={before} glass={pot}>{phone(0)}{phone(1)}</Scene>
    {flight && <Flying text={flight.text} from={flight.from} to={flight.to} landing={landing} />}
  </>;
}

/** The money is seen to go from the pot to the card. */
function Flying({ text, from, to, landing }: { text: string; from: DOMRect; to: DOMRect; landing: boolean }) {
  const mid = (r: DOMRect) => [r.left + r.width / 2 - 55, r.top + r.height / 2 - 24], [x, y] = mid(from), [tx, ty] = mid(to);
  return <div class="fly" aria-hidden="true" style={{ left: `${x}px`, top: `${y}px`, transform: landing ? `translate(${tx - x}px, ${ty - y}px)` : 'none' }}>{text}</div>;
}

function Scene({ view, before, glass, end, children }: { view: PageView; before?: Entry[]; glass?: { current: HTMLDivElement | null }; /** Below the pot. */ end?: ComponentChildren; children: ComponentChildren }) {
  const going = view.members.filter((m) => m.goes).map((m) => m.name), has = view.entries.length > 0, groups = backGroups(view), apart = view.entries.some((e) => e.without);
  return <div class="scene">
    <section class="box pot1" aria-label={t('The shared pot')}>
      <h2>{t('The shared pot')}</h2>
      <div class="sum"><Amount cents={view.pot} /></div>
      <Pot view={view} glass={glass} />
      <Tally view={view} before={before} />
      <Coming view={view} />
      {end}
    </section>
    {children}
    <section class={`box phone1 ${has ? '' : 'off'}`} aria-label={t('The families’ phones')}>
      <h2>{t('The families’ phones')}</h2>
      <p class="tag">{t('Example families')}</p>
      {!has && <div class="none">{t('Nothing paid in yet')}</div>}
      {has && !view.settled && <p class="live">{t('In the pot:')} <b>{usd(view.pot)}</b></p>}
      {view.settled && groups.map((g) => <p key={g.who[0].id} class="home"><span>{groups.length > 1 ? t('Back: {who}', { who: named(view, g.who) }) : t('Back')}</span><strong>{usd(g.cents)}</strong></p>)}
      <List view={view} before={before} />
      {view.cards.map((c) => { const text = view.settled ? afterwards(view, c) : cardNews(view, c); return text && <p key={c.id} class={`news ${c.frozen ? 'cold' : ''}`}>{text}</p>; })}
      {has && !view.settled && apart && <div class="nowback"><b>{t('If the pot were closed now, this would come back:')}</b><BackGroups view={view} /></div>}
      {has && !view.settled && <p class="quiet">{t('You see every payment. Only {names} can pay from the pot.', { names: list(going) })}</p>}
    </section>
  </div>;
}

// ---- free play ---------------------------------------------------------------------

function Free({ demo, setDemo, view, gone, onAgain, onStory }: Part & { onStory(): void }) {
  const [error, setError] = useState<string | null>(null), before = useBefore(view), ready = !!demo && view.entries.length > 0;
  const start = () => { setError(null); startDemo().then(setDemo, (e) => setError(failure(e))); };
  useEffect(start, []);
  const others = view.members.filter((m) => !m.example && !NAMES.includes(m.name)).map((m) => m.name), ending = useSend((a) => act(demo!.who[0], a));
  return <>
    <div class="tell">
      <div aria-live="polite"><small>{t('Try it yourself')}</small><h2>{gone ? t('This pot is gone.') : view.settled ? t('The trip is over.') : error && !ready ? t('It has not started yet.') : ready ? t('Now you are Ms Weber and Mr Klein.') : t('The families are paying in.')}</h2>
        <p>{error ?? (view.settled ? (view.settling ? t('What was left is on its way back to the families. Do you want to try something else?') : t('What was left is back with the families. Do you want to try something else?')) : ready ? t('Take a card, fetch the money for a bill and pay it. Somebody is not part of it? Leave them out. When everything is paid, pay back the rest below the pot.') : t('One moment, then it is your turn.'))}</p></div>
      <div class="go1">
        {error || gone || view.settled ? <button type="button" class="btn big hint" onClick={error && !demo ? start : onAgain}>{error && !demo ? t('Try again') : t('Start over')}</button> : null}
        <button type="button" class={`btn line ${error || gone || view.settled ? 'below' : ''}`} onClick={onStory}>{t('Show me again how it works')}</button>
      </div>
    </div>
    <Scene view={view} before={before} end={ready && !view.settled && <><Settle view={view} me={nobody('', -1)} on={ending} /><Problem text={ending.error} /></>}>
      {([0, 1] as const).map((who) => {
        const me = view.members.find((m) => m.name === NAMES[who])!;
        return <section key={`${demo?.code}${who}`} class={`box phone1 ${ready ? '' : 'off'}`} aria-label={t('{of} phone', { of: of(me.name) })}>
          <h2>{t('{of} phone', { of: of(me.name) })}</h2>
          {!ready ? <div class="none">{t('No card yet')}</div>
            : view.settled ? <Settled view={view} me={me} />
            : <Companion noEnd view={view} me={me} send={(a) => act(demo!.who[who], a)} label={t('{of} card', { of: of(me.name) })} />}
        </section>;
      })}
    </Scene>
    {ready && !view.settled && <div class="join">
      <h2>{t('Join with real phones')}</h2>
      <p>{t('Scan a code with the camera of a phone. It then shares this pot, and everything you do shows up there and here.')}{others.length > 0 && <b> {t('{names} joined.', { names: list(others) })}</b>}</p>
      <div class="invites"><FamilyInvite url={familyLink(demo!.code)} self={secondSelf(demo!.code)} /><CompanionInvite url={companionLink(demo!.code, demo!.key)} /></div>
    </div>}
  </>;
}

function Settled({ view, me }: { view: TripView; me: PublicMember }) {
  const own = ownCard(view, me.id), left = own && leftover(view, own, me.id);
  return <>{own ? <PCard view={view} card={own} title={t('{of} card', { of: of(me.name) })} /> : <div class="none">{t('No card')}</div>}<ul class="feed"><li><b>{t('Everything is settled')}</b>{view.settling ? t('What was left is on its way back to the families.') : t('What was left is back with the families.')}</li></ul>{left && <p class="news">{left}</p>}</>;
}
