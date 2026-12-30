import '@fontsource-variable/parkinsans/index.css';
import './style.css';
import { render, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { Joined, Status } from '../../src/core/protocol.ts';
import { CARD_PRICE, loadFee, startCost } from '../../src/core/ledger.ts';
import { act, ApiFailure, createTrip, joinTrip, money, readStatus, recall, remember, short, useTrip } from './api.ts';
import { Mark, Qr } from './parts.tsx';
import { Phone } from './phone.tsx';
import { Stage } from './stage.tsx';

function Shell({ children, small }: { children: ComponentChildren; small?: boolean }) {
  return <>
    <header class={`top ${small ? 'small' : ''}`}><a href="/" class="brand"><Mark />Potluck Card</a><span class="test">Demo with test money</span></header>
    <main>{children}</main>
  </>;
}

/** Says only what this server is really connected to. */
function RealPart() {
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => { readStatus().then(setStatus, () => {}); }, []);
  if (!status) return null;
  return <>
    <h2>What is real in this demo</h2>
    <p class="real">{status.engine === 'sandbox' ? 'The card is a test card from the Vibed Cards API sandbox: made, loaded, charged, frozen and refilled through the same calls a live card uses.' : 'The card is simulated on our own server right now, with the same steps as the Vibed Cards API.'} {status.chain === 'devnet' ? 'The pot is an address on Solana devnet. Chipping in and paying back are devnet transactions in Circle’s test USDC, at one hundredth of the amount shown.' : 'Payments are simulated right now, nothing goes to Solana.'} No real card, no real money. The names are made up.</p>
    <p class="real">With a live card, a refill usually takes a few minutes instead of seconds.</p>
  </>;
}

const Home = () => <Shell>
  <Stage />
  <section class="facts" aria-label="How it holds up">
    <h2>Four fair questions</h2>
    <div class="qa">
      <article><h3>Everyone has the same card. Who paid?</h3><p>After each purchase all phones ask “Who was it?”. Until someone answers, the card does not refill.</p></article>
      <article><h3>What if someone empties it?</h3><p>The money sits in the pot, not on the card. The card carries only the amount your group chose. Until someone says “Me”, nobody can spend more than that. And anyone can freeze it.</p></article>
      <article><h3>Why not pay and split later?</h3><p>Nobody lends the group money, and nobody runs after it. When the trip ends, it is settled.</p></article>
      <article><h3>What does it cost?</h3><p>A new virtual card is $20.10, once. Loading it costs 3%. Four people who load $240 pay about $6.83 each in total. The card’s bank may add small fees on some purchases, such as abroad.</p></article>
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
    try { const t = await createTrip({ name, suggested, limit }); location.href = `/t/${t.code}`; } catch (x) { setError(x instanceof ApiFailure ? x.message : 'Try again.'); setBusy(false); }
  };
  return <Shell small><form class="form" onSubmit={go}>
    <h1>Start a trip</h1>
    <label>Where are you going?<input value={name} maxLength={28} placeholder="Lisbon" onInput={(e) => setName(e.currentTarget.value)} /></label>
    <label>Each of you puts in about <b>{short(suggested)}</b><input type="range" min={2000} max={30000} step={1000} value={suggested} onInput={(e) => setSuggested(Number(e.currentTarget.value))} /></label>
    <label>At most on the card at once <b>{short(limit)}</b><input type="range" min={2000} max={30000} step={1000} value={limit} onInput={(e) => setLimit(Number(e.currentTarget.value))} /></label>
    <p class="note">Until someone says “Me”, nobody can spend more than that. The card starts once the pot holds {money(startCost(limit))}: {money(CARD_PRICE)} for the card, {money(limit)} on it, {money(loadFee(limit))} for loading.</p>
    {error && <p class="error" role="alert">{error}</p>}
    <button class="btn" disabled={busy}>{busy ? 'One moment' : 'Create the trip'}</button>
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
  if (gone) return <Shell small><div class="form"><h1>This trip has ended.</h1><p class="lead">Trips in this demo are deleted after a while.</p><a class="btn" href="/new">Start a new trip</a></div></Shell>;
  if (!view) return <Shell small><p class="form lead">{online ? 'Opening the trip.' : 'No connection. Trying again.'}</p></Shell>;
  const me = who && view.members.find((m) => m.id === who.member);
  if (!me) {
    const join = async (e: Event) => {
      e.preventDefault(); setBusy(true); setError(null);
      try { const j = await joinTrip(code, name); remember(j); setWho(j); } catch (x) { setError(x instanceof ApiFailure ? x.message : 'Try again.'); } finally { setBusy(false); }
    };
    return <Shell small><form class="form" onSubmit={join}>
      <h1>{view.name}</h1>
      <p class="lead">{view.members.length ? `${view.members.map((m) => m.name).join(', ')} ${view.members.length === 1 ? 'is' : 'are'} in.` : 'You are the first one here.'} {view.settled ? 'This trip is already settled.' : 'Join with your part.'}</p>
      {!view.settled && <><label>Your nickname<input value={name} maxLength={16} autocomplete="off" placeholder="Any nickname" onInput={(e) => setName(e.currentTarget.value)} /></label>
        <p class="note">A made-up name is best. We never ask for your real name, phone number or email.</p>
        {error && <p class="error" role="alert">{error}</p>}
        <button class="btn" disabled={busy || !name.trim()}>{busy ? 'One moment' : 'Join the trip'}</button></>}
    </form></Shell>;
  }
  const url = `${location.origin}/t/${code}`;
  const copy = async () => { try { await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2500); } catch { /* the link stands above, it can be selected */ } };
  return <div class="solo">
    <div class="strip"><span>{view.name}</span><button type="button" aria-expanded={inviting} onClick={() => setInviting(!inviting)}>Invite</button><span class="test">Test money</span></div>
    {inviting && <section class="invite" aria-label="Invite someone">
      <Qr text={url} />
      <div>
        <p>Scan this, or open the link:</p>
        <p class="url">{url.replace(/^https?:\/\//, '')}</p>
        <div class="two">
          <button type="button" class="btn soft" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
          {'share' in navigator && <button type="button" class="btn soft" onClick={() => navigator.share({ title: `Potluck Card: ${view.name}`, url }).catch(() => {})}>Send</button>}
        </div>
        <button type="button" class="btn line" onClick={() => setInviting(false)}>Close</button>
      </div>
    </section>}
    {!online && <p class="offline" role="status">No connection. Trying again.</p>}
    <Phone view={view} me={me} send={(a) => act(who, a)} />
  </div>;
}

const trip = location.pathname.match(/^\/t\/([A-Za-z0-9]{8})\/?$/);
render(trip ? <TripPage code={trip[1].toUpperCase()} /> : location.pathname.startsWith('/new') ? <NewTrip /> : <Home />, document.getElementById('app')!);
