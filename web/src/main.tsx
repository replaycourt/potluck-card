import '@fontsource-variable/parkinsans/index.css';
import './style.css';
import { render, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Joined, Status } from '../../src/core/protocol.ts';
import { EACH_OF_FOUR, LIMIT } from '../../src/core/example.ts';
import { CARD_PRICE, loadFee, startCost, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { act, ApiFailure, createTrip, joinTrip, readStatus, recall, remember, useTrip } from './api.ts';
import { lang, money, short, t } from './i18n.ts';
import { Mark, Qr } from './parts.tsx';
import { Phone } from './phone.tsx';
import { Stage } from './stage.tsx';

/** Reloads the page in the other language; it stays that way on this device. */
const Switch = () => <a class="lang" href={`?lang=${lang === 'de' ? 'en' : 'de'}`} hreflang={lang === 'de' ? 'en' : 'de'}>{lang === 'de' ? 'English' : 'Deutsch'}</a>;

function Shell({ children, small }: { children: ComponentChildren; small?: boolean }) {
  return <>
    <header class={`top ${small ? 'small' : ''}`}><a href="/" class="brand"><Mark />Potluck Card</a><span class="right"><Switch /><span class="test">{t('Demo with test money')}</span></span></header>
    <main>{children}</main>
  </>;
}

/** Says only what this server is really connected to. */
function RealPart() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => { readStatus().then(setStatus, () => {}); }, []);
  if (!status) return null;
  return <>
    <h2>{t('What is real in this demo')}</h2>
    <p class="real">{status.engine === 'sandbox' ? t('The card is a test card from Vibed, a service that makes payment cards for other apps. It is made, loaded, used and frozen through the same calls as a real one (Vibed Cards API, sandbox).') + ' ' + t('When their test service is full, our own server plays the card, and the trip says so.') : t('Right now our own server plays the card, with the same steps as Vibed, a service that makes payment cards for other apps.')} {status.chain === 'devnet' ? t('The pot is an account on the test network of Solana, a network for sending digital money. Paying in and paying back are transfers there, in Circle’s test USDC on devnet, at one hundredth of the amount shown.') : t('Right now no money is sent anywhere, not even test money.')} {t('No real card, no real money. The names are made up.')}</p>
    <p class="real">{t('With a live card, topping up usually takes a few minutes instead of seconds.')}</p>
  </>;
}

const Home = () => <Shell>
  <Stage />
  <section class="facts" aria-label={t('Good questions')}>
    <h2>{t('Good questions')}</h2>
    <div class="qa">
      <article><h3>{t('We all have the same card. Who paid?')}</h3><p>{t('After each payment the phones ask. One tap is enough.')}</p></article>
      <article><h3>{t('What if someone spends everything?')}</h3><p>{t('Not at once: only a small amount is on the card, for example {limit}. The rest stays in the pot. If something costs more, one tap loads what is missing. Everyone sees each payment, and anyone can freeze the card.', { limit: short(LIMIT) })}</p></article>
      <article><h3>{t('Why not just pay and split later?')}</h3><p>{t('Because then one of you pays for everyone and has to ask for the money. Here nobody owes anybody anything.')}</p></article>
      <article><h3>{t('What does it cost?')}</h3><p>{t('The card costs {card}, once. Loading it costs {percent}%. Four people who load {load} pay about {each} each in total. The card’s bank may add small fees on some payments, such as abroad.', { card: money(CARD_PRICE), percent: LOAD_FEE_PERCENT, load: short(24_000), each: money(EACH_OF_FOUR) })}</p></article>
    </div>
    <RealPart />
  </section>
</Shell>;

function NewTrip() {
  const [name, setName] = useState('');
  const [suggested, setSuggested] = useState(10000);
  const [limit, setLimit] = useState(6000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (e: Event) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { const t = await createTrip({ name, suggested, limit }); location.href = `/t/${t.code}`; } catch (x) { setError(x instanceof ApiFailure ? x.message : t('Try again.')); setBusy(false); }
  };
  return <Shell small><form class="form" onSubmit={go}>
    <h1>{t('Start a trip')}</h1>
    <label>{t('Where are you going?')}<input value={name} maxLength={28} placeholder={t('Lisbon')} onInput={(e) => setName(e.currentTarget.value)} /></label>
    <label>{t('Each of you pays in about')} <b>{short(suggested)}</b><input type="range" min={2000} max={30000} step={1000} value={suggested} onInput={(e) => setSuggested(Number(e.currentTarget.value))} /></label>
    <label>{t('Kept on the card')} <b>{short(limit)}</b><input type="range" min={2000} max={30000} step={1000} value={limit} onInput={(e) => setLimit(Number(e.currentTarget.value))} /></label>
    <p class="note">{t('The rest stays in the pot, so nobody can spend everything at once. If something costs more, one tap loads what is missing. You get the card when {total} is in the pot: {card} for the card, {limit} on it, {load} for loading.', { total: money(startCost(limit)), card: money(CARD_PRICE), limit: money(limit), load: money(loadFee(limit)) })}</p>
    {error && <p class="error" role="alert">{error}</p>}
    <button class="btn" disabled={busy}>{busy ? t('One moment') : t('Create the trip')}</button>
  </form></Shell>;
}

function TripPage({ code }: { code: string }) {
  const { view, online, gone } = useTrip(code);
  const [who, setWho] = useState<Joined | null>(() => recall(code));
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [inviting, setInviting] = useState(false);
  if (gone) return <Shell small><div class="form"><h1>{t('This trip has ended.')}</h1><p class="lead">{t('Trips in this demo are deleted after a while.')}</p><a class="btn" href="/new">{t('Start a new trip')}</a></div></Shell>;
  if (!view) return <Shell small><p class="form lead">{online ? t('Opening the trip.') : t('No connection. Trying again.')}</p></Shell>;
  const me = who && view.members.find((m) => m.id === who.member);
  if (!me) {
    const join = async (e: Event) => {
      e.preventDefault(); setBusy(true); setError(null);
      try { const j = await joinTrip(code, name); remember(j); setWho(j); } catch (x) { setError(x instanceof ApiFailure ? x.message : t('Try again.')); } finally { setBusy(false); }
    };
    return <Shell small><form class="form" onSubmit={join}>
      <h1>{t(view.name)}</h1>
      <p class="lead">{view.members.length ? t(view.members.length === 1 ? '{names} is in.' : '{names} are in.', { names: view.members.map((m) => m.name).join(', ') }) : t('You are the first one here.')} {view.settled ? t('This trip is already settled.') : t('Everyone pays in first. Then you all pay with the same card. What is left goes back to everyone.')}</p>
      {!view.settled && <><label>{t('What shall we call you?')}<input value={name} maxLength={16} autocomplete="off" placeholder={t('Any nickname')} onInput={(e) => setName(e.currentTarget.value)} /></label>
        <p class="note">{t('A made-up name is best. We never ask for your real name, phone number or email.')}</p>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="btn" disabled={busy || !name.trim()}>{busy ? t('One moment') : t('Join the trip')}</button></>}
    </form></Shell>;
  }
  const url = `${location.origin}/t/${code}`;
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* the link stands above, it can be selected */ } };
  return <div class="solo">
    <div class="strip"><span>{t(view.name)}</span><button type="button" aria-expanded={inviting} onClick={() => setInviting(!inviting)}>{t('Invite')}</button><Switch /><span class="test">{t('Test money')}</span></div>
    {inviting && <section class="invite" aria-label={t('Invite someone')}>
      <Qr text={url} />
      <div>
        <p>{t('Scan this, or open the link:')}</p>
        <p class="url">{url.replace(/^https?:\/\//, '')}</p>
        <div class="two">
          <button type="button" class="btn soft" onClick={copy}>{copied ? t('Copied') : t('Copy')}</button>
          {'share' in navigator && <button type="button" class="btn soft" onClick={() => navigator.share({ title: `Potluck Card: ${view.name}`, url }).catch(() => {})}>{t('Send')}</button>}
        </div>
        <button type="button" class="btn line" onClick={() => setInviting(false)}>{t('Close')}</button>
      </div>
    </section>}
    {view.engine === 'local' && <p class="offline">{t('This trip runs with our own copy of the card service.')}</p>}
    {!online && <p class="offline" role="status">{t('No connection. Trying again.')}</p>}
    <Phone view={view} me={me} send={(a) => act(who, a)} />
  </div>;
}

const trip = location.pathname.match(/^\/t\/([A-Za-z0-9]{8})\/?$/);
render(trip ? <TripPage code={trip[1].toUpperCase()} /> : location.pathname.startsWith('/new') ? <NewTrip /> : <Home />, document.getElementById('app')!);
