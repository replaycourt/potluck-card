import '@fontsource-variable/parkinsans/index.css';
import './style.css';
import './card.css';
import { render, type ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { COSTS, EACH, FAMILIES, TRIP } from '../../src/core/example.ts';
import { FIRST_NAMES } from '../../src/core/names.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT, MAX_PAY, MIN_FIRST_LOAD, MIN_LOAD } from '../../src/core/ledger.ts';
import { NAME_MAX, TRIP_MAX, type Joined, type TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, companionLink, createTrip, familyLink, joinTrip, keyInLink, recall, remember, useTrip } from './api.ts';
import { choose, lang, list, page, t, usd } from './i18n.ts';
import { CardParts, Mark } from './card.tsx';
import { Opening } from './opening.tsx';
import { CompanionInvite, FamilyInvite } from './parts.tsx';
import { Phone } from './phone.tsx';
import { tripIn } from './reading.ts';
import { Stage } from './stage.tsx';
import { Why } from './why.tsx';
import { ownKey, useSigning } from './wallet.ts';

/** Reloads the page in the other language; it stays that way on this device. */
const Switch = () => <a class="lang" onClick={() => choose(lang === 'de' ? 'en' : 'de')} href={`?lang=${lang === 'de' ? 'en' : 'de'}${location.hash}`} hreflang={lang === 'de' ? 'en' : 'de'}>{lang === 'de' ? 'English' : 'Deutsch'}</a>;

const Head = () => <header class="top"><a href={page('/')} class="brand"><Mark />Potluck Card</a><span class="right"><Switch /><span class="test">{t('Demo with test money')}</span></span></header>;

const Shell = ({ children }: { children: ComponentChildren }) => <><Head /><main>{children}</main></>;

/** The start page: the photo, then the story, then the questions. */
const Home = () => <><Opening onStart={() => document.querySelector('.stage')!.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })}><Head /></Opening><main>
  <Stage />
  <Why />
  <section class="facts" aria-label={t('Good questions')}>
    <div class="qa">
      <article><h3>{t('Who can pay?')}</h3><p>{t('Only who goes along and takes a card. The families pay in and see every payment.')}</p></article>
      <article><h3>{t('Where does a card come from?')}</h3><p>{t('You tap “I take a card”. It is paid from the pot, {card} once for each card, and the card service Vibed makes it as soon as the first money is fetched onto it.', { card: usd(CARD_PRICE) })}</p></article>
      <article><h3>{t('How does money get onto it?')}</h3><p>{t('You fetch it from the pot, as much as the bill is. The card service takes {percent}% for that, also from the pot. After paying, the card is empty again. Only small bills leave something on it for the next one: the card service puts at least {first} on a new card, and at least {later} at a time after that. From a card there is no way back into the pot.', { percent: LOAD_FEE_PERCENT, first: usd(MIN_FIRST_LOAD), later: usd(MIN_LOAD) })}</p></article>
      <article><h3>{t('What if the pot is not enough?')}</h3><p>{t('The page says how big a bill it is still enough for. The families can pay in more at any time, {max} each in all at most.', { max: usd(MAX_PAY) })}</p></article>
      <article><h3>{t('What if somebody stays behind?')}</h3><p>{t('Before a bill is paid, the teacher taps who is not part of it: say a child is ill and stays at the hostel while the class goes to the museum. Then the other families share that bill. Nobody is asked for a reason.')}</p></article>
      <article><h3>{t('Where is the money?')}</h3><p>{t('In a digital account of its own, only for this trip, which the page keeps. From there it only goes onto the cards of the companions or back to the families. Everyone can look up what is in it at any time.')}</p></article>
      <article><h3>{t('What does it cost?')}</h3><p>{t('{card} for each card, once, and {percent}% whenever money is fetched. At the end of the example above that is {costs} for each family, of {each}. With a real card the bank behind it takes small fees from the card as well: {phone}% when paying with the phone, {small} on payments under {under}, 1 to 2% abroad, {other} in another currency. So a little more than the bill has to be on it then.', { card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT, costs: usd(COSTS), each: usd(EACH), phone: lang === 'de' ? '0,2' : '0.2', small: usd(30), under: usd(5000), other: usd(40) })}</p></article>
    </div>
    <div class="own-trip"><div><h2>{t('Start a trip of your own')}</h2><p>{t('You get two links, each with a QR code to scan: one for the families, one for those who go along. Nobody needs an app or an account.')}</p></div><a class="btn" href={page('/new')}>{t('Start a trip')}</a></div>
    <h2>{t('What is real here, and what is acted out')}</h2>
    <div class="real">
      <div><h3>{t('Real')}</h3><ul>
        <li>{t('The trip itself: everything you do happens on our server, and every phone on the trip sees it.')}</li>
        <li>{t('The cards. They are test cards from Vibed, a card service, and are made, loaded, used and frozen with the same commands as cards with real money. If Vibed has given out all its test cards, our own server imitates one, and the page says so. (For experts: Vibed Cards API, sandbox.)')}</li>
        <li>{t('The way of the money into the pot and back. These are real transfers in a network for digital money, but in its test version, with money that is worth nothing. Who pays in on a phone of their own signs there, with a key that never leaves it. The example families share one in and one back. If that network is down, the page says so. (For experts: Circle’s test USDC on Solana devnet, one ten-thousandth of the amount shown.)')}</li>
      </ul></div>
      <div><h3>{t('Acted out')}</h3><ul>
        <li>{t('The money. It is test money and worth nothing.')}</li>
        <li>{t('Paying in. Here one tap does it. With real money the families would pay in USDC, digital dollars. Paying in and getting money back by bank transfer is not part of it yet.')}</li>
        <li>{t('The card terminal at the till. Here you only press “Pay now”.')}</li>
        <li>{t('The {n} example families, from {first} to {last}, and Ms Weber and Mr Klein. All these names are made up, and nobody is behind them.', { n: FAMILIES, first: FIRST_NAMES[0], last: FIRST_NAMES[FAMILIES - 1] })}</li>
        <li>{t('The waiting. With a real card fetched money is usually there after about a minute, now and then only after an hour, and from {large} on the card service checks it by hand first. So for a large bill it is best fetched well ahead.', { large: usd(80000) })}</li>
      </ul></div>
    </div>
    <p class="also"><a href="/film/">{t('The film, 94 seconds, in English')}</a></p>
  </section>
</main></>;

function NewTrip() {
  const [name, setName] = useState(''), [who, setWho] = useState(''), [suggested, setSuggested] = useState(EACH), [everyone, setEveryone] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const made = useRef<{ as: string; trip: Awaited<ReturnType<typeof createTrip>>; /** Asked to join under this name, and no answer came. */ asked?: string } | null>(null);
  const go = async (e: Event) => {
    e.preventDefault(); setBusy(true); setError(null);
    try {
      // When joining did not work, the trip is there all the same: the next try joins it instead of making one more.
      const as = JSON.stringify([name, suggested, everyone]);
      const make = async () => { made.current = { as, trip: await createTrip({ name, suggested, everyonePays: everyone }) }; };
      const join = async () => {
        const m = made.current!; m.asked = who;
        try { return await joinTrip(m.trip.code, who, everyone ? undefined : m.trip.key, await ownKey()); } catch (x) { if (x instanceof ApiFailure && !['OFFLINE', 'HTTP', 'INTERNAL', 'NAME_TAKEN'].includes(x.code)) m.asked = undefined; throw x; } // a plain no: nobody has joined
      };
      if (made.current?.as !== as || (made.current.asked ?? who) !== who) await make();
      let joined: Joined;
      try { joined = await join(); } catch (x) {
        // Nobody else knows this trip: that is us, and only the answer got lost. Without it this phone cannot be that person, so it begins anew.
        if (!(x instanceof ApiFailure && x.code === 'NAME_TAKEN')) throw x;
        await make(); joined = await join();
      }
      remember(joined);
      location.href = page(`/t/${joined.code}`);
    } catch (x) { setError(x instanceof ApiFailure ? x.message : t('Something went wrong. Try again.')); setBusy(false); }
  };
  return <Shell><form class="form" onSubmit={go}>
    <h1>{t('Start a trip')}</h1>
    <label class="field"><span>{t('What is the trip called?')}</span><input value={name} maxLength={TRIP_MAX} autocomplete="off" placeholder={t(TRIP)} onInput={(e) => setName(e.currentTarget.value)} /></label>
    <label class="field"><span>{everyone ? t('How much does each person pay in?') : t('How much does each family pay in?')} <b>{usd(suggested)}</b></span><input type="range" min={1000} max={50000} step={1000} value={suggested} onInput={(e) => setSuggested(Number(e.currentTarget.value))} /></label>
    <label class="check"><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.currentTarget.checked)} /><span><b>{t('Everyone who pays in may also pay')}</b>{t('For friends. For a class trip leave this off: then only those who go along can pay.')}</span></label>
    <label class="field"><span>{t('What shall we call you?')}</span><input value={who} maxLength={NAME_MAX} autocomplete="off" placeholder={t('Any nickname')} onInput={(e) => setWho(e.currentTarget.value)} /></label>
    <p class="note">{everyone ? t('You are the first one on the trip. On the next page there is a link for the others.') : t('You are the first one who goes along. On the next page there are two links: one for the families, one for others who go along.')}</p>
    <p class="note">{t('A made-up name is best. We never ask for your real name, phone number or email.')}</p>
    {error && <p class="problem" role="alert">{error}</p>}
    <button class="btn big" disabled={busy || !name.trim() || !who.trim()}>{busy ? t('One moment') : t('Create the trip')}</button>
  </form></Shell>;
}

function Join({ view, known, onJoin, onStay }: { view: TripView; /** Who this phone is on the trip already, as a family. */ known?: string; onJoin(j: Joined): void; onStay(): void }) {
  const [name, setName] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const key = view.everyonePays ? undefined : keyInLink(), going = view.members.filter((m) => m.goes).map((m) => m.name);
  const join = async (e: Event) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { onJoin(await joinTrip(view.code, name, key, await ownKey())); } catch (x) { setError(x instanceof ApiFailure ? x.message : t('Something went wrong. Try again.')); } finally { setBusy(false); }
  };
  return <Shell><form class="form" onSubmit={join}>
    <h1>{view.name}</h1>
    {view.settled ? <p class="lead">{t('This trip is already settled.')}</p> : <>
      <p class="lead">{key ? t('This is the link for those who go along: you can take a card and pay from the shared pot.') : view.everyonePays ? t('Everyone pays into one pot, and everyone can pay from it. What is left goes back to everyone.') : going.length ? t('All families pay into one pot and see every payment. Only {names} can pay from it. What is left goes back to everyone.', { names: list(going) }) : t('All families pay into one pot and see every payment. What is left goes back to everyone.')}</p>
      {known && <p class="news">{t('On this phone you are already on the trip as {name}. Now you join once more, as somebody who goes along.', { name: known })}</p>}
      <label class="field"><span>{t('What shall we call you?')}</span><input value={name} maxLength={NAME_MAX} autocomplete="off" placeholder={t('Any nickname')} onInput={(e) => setName(e.currentTarget.value)} /></label>
      <p class="note">{t('A made-up name is best. We never ask for your real name, phone number or email.')}</p>
      {error && <p class="problem" role="alert">{error}</p>}
      <button class="btn big" disabled={busy || !name.trim()}>{busy ? t('One moment') : t('Join the trip')}</button>
      {known && <button type="button" class="btn line" onClick={onStay}>{t('Go on as {name}', { name: known })}</button>}
    </>}
  </form></Shell>;
}

function TripPage({ code }: { code: string }) {
  const { view, online, gone } = useTrip(code);
  const [who, setWho] = useState<Joined | null>(() => recall(code)), [stay, setStay] = useState(false), [inviting, setInviting] = useState<boolean>();
  useSigning(view, who);
  const me = who && view?.members.find((m) => m.id === who.member), asCompanion = !!keyInLink() && !!me && !me.goes && !view?.everyonePays && !view?.settled && !stay;
  // Alone on the trip: the links come first, and stay until they are closed.
  useEffect(() => { if (view && me) setInviting((now) => now ?? view.members.length === 1); }, [!!view, !!me]);
  // Once somebody is on the trip the key has done its work: it does not stay in the address.
  useEffect(() => { if (me && !asCompanion && location.hash) history.replaceState(null, '', location.pathname + location.search); }, [me?.id, asCompanion]);
  if (gone) return <Shell><div class="form"><h1>{t('We cannot find this trip.')}</h1><p class="lead">{t('Maybe the link is not complete. Or the trip has ended: trips in this demo are deleted after a while.')}</p><a class="btn" href={page('/new')}>{t('Start a new trip')}</a></div></Shell>;
  if (!view) return <Shell><p class="form lead">{online ? t('Opening the trip.') : t('No connection. Trying again.')}</p></Shell>;
  if (!me || asCompanion) return <Join view={view} known={me?.name} onStay={() => setStay(true)} onJoin={(j) => { remember(j); setWho(j); }} />;
  const open = !view.settled && !!inviting, everyone = view.everyonePays;
  return <div class="solo">
    <p class="demo">{t('Demo with test money')}</p>
    <header class="strip"><div><h1>{view.name}</h1><p>{me.name}</p></div>{!view.settled && <button type="button" aria-expanded={open} onClick={() => setInviting(!open)}>{open ? t('Done') : t('Invite')}</button>}</header>
    <main class="screen">
      {!online && <p class="offline" role="status">{t('No connection. Trying again.')}</p>}
      {open && <div class="invites"><FamilyInvite url={familyLink(code)} everyone={everyone} />{!everyone && who.key && <CompanionInvite url={companionLink(code, who.key)} />}</div>}
      <Phone view={view} me={me} send={(a) => act(who, a)} />
      <footer>{view.engine === 'local' && <p class="note">{t('The cards here are imitations. The card service is not part of it right now.')}</p>}<Switch /></footer>
    </main>
  </div>;
}

const trip = tripIn(location.pathname);
const app = document.getElementById('app')!; app.replaceChildren(); // the hint for a page that stays empty goes
render(<><CardParts />{trip ? <TripPage code={trip} /> : location.pathname.startsWith('/new') ? <NewTrip /> : <Home />}</>, app);
// The program is there: the tries of the front door (web/public/_worker.js) to load it begin at zero again. Only the
// style sheet can still be missing while a new version is on its way: then the page loads once more, as it does there, unless somebody has begun to use it.
try {
  const tries = Number(sessionStorage.getItem('again')) || 0;
  if (getComputedStyle(document.documentElement).getPropertyValue('--ink')) sessionStorage.removeItem('again');
  else if (tries < 5) { sessionStorage.setItem('again', String(tries + 1)); let busy = false; for (const e of ['input', 'click']) addEventListener(e, () => { busy = true; }, { once: true }); setTimeout(() => { if (!busy) location.reload(); }, 800 * (tries + 1)); }
} catch { /* no storage, no tries */ }
