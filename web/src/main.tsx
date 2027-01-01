import './style.css';
import './site.css';
import './card.css';
import { render } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { EACH, TRIP } from '../../src/core/example.ts';
import { NAME_MAX, TRIP_MAX, type Joined, type TripView } from '../../src/core/protocol.ts';
import { act, ApiFailure, companionLink, createTrip, familyLink, joinTrip, keyInLink, recall, remember, useTrip } from './api.ts';
import { list, page, t, usd } from './i18n.ts';
import { CardParts } from './card.tsx';
import { Home } from './home.tsx';
import { CompanionInvite, FamilyInvite } from './parts.tsx';
import { Phone } from './phone.tsx';
import { Real } from './real.tsx';
import { tripIn } from './reading.ts';
import { mayTry, secondSelf } from './self.ts';
import { Shell, Start, Switch } from './site.tsx';
import { Stage } from './stage.tsx';
import { Why } from './why.tsx';
import { ownKey, useSigning } from './wallet.ts';

/** One trip step by step, then one's own turn, and the reasons to do it this way. */
const How = () => <Shell><h1 class="page-head">{t('One trip, step by step')}</h1><Stage /><Why /><Start /></Shell>;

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
    <p class="note">{everyone ? t('You are the first one on the trip. On the next page there is a link for the others.') : t('You are going along and can pay. On the next page there are two links: one for the families, one for others who go along.')}</p>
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
      {open && <div class="invites"><FamilyInvite url={familyLink(code)} self={mayTry(me.goes, everyone) ? secondSelf(code) : undefined} everyone={everyone} />{!everyone && who.key && <CompanionInvite url={companionLink(code, who.key)} />}</div>}
      <Phone view={view} me={me} send={(a) => act(who, a)} />
      <footer>{view.engine === 'local' && <p class="note">{t('The cards people pay with from the pot are imitations right now. The card service is not part of it.')}</p>}<Switch /></footer>
    </main>
  </div>;
}

const trip = tripIn(location.pathname);
const app = document.getElementById('app')!; app.replaceChildren(); // the hint for a page that stays empty goes
render(<><CardParts />{trip ? <TripPage code={trip} /> : location.pathname.startsWith('/new') ? <NewTrip /> : /^\/how\/?$/.test(location.pathname) ? <How /> : /^\/real\/?$/.test(location.pathname) ? <Shell><Real /></Shell> : <Home />}</>, app);
// The program is there: the tries of the front door (web/public/_worker.js) to load it begin at zero again. Only the
// style sheet can still be missing while a new version is on its way: then the page loads once more, as it does there, unless somebody has begun to use it.
try {
  const tries = Number(sessionStorage.getItem('again')) || 0;
  if (getComputedStyle(document.documentElement).getPropertyValue('--ink')) sessionStorage.removeItem('again');
  else if (tries < 5) { sessionStorage.setItem('again', String(tries + 1)); let busy = false; for (const e of ['input', 'click']) addEventListener(e, () => { busy = true; }, { once: true }); setTimeout(() => { if (!busy) location.reload(); }, 800 * (tries + 1)); }
} catch { /* no storage, no tries */ }
