// "Check it yourself", beside every payment: a short receipt in plain words. For what moved into the pot or out of it, the
// browser looks it up in the public ledger itself. What only a card or payment service has told us says that, and no more.
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { CARD_PRICE, loadFee, mostToLoad } from '../../src/core/ledger.ts';
import type { PublicCard, Purchase, Receipt, TripView } from '../../src/core/protocol.ts';
import { lang, list, of, said, t, to, usd } from './i18n.ts';
import { lookUp, type Found } from './lookup.ts';
import { caughtUp, proofOf, toBanks, type Proof } from './reading.ts';

/** The pot as it is right now, for pages that show an earlier moment: a payment that was on its way then is there by now. */
export const Latest = createContext<TripView | null>(null);

const when = (ms: number) => new Date(ms).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
/** One cent of the demo is a millionth of a USDC there. */
export const moved = (cents: number) => `${(Math.abs(cents) / 1e6).toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { maximumFractionDigits: 6 })} USDC`;
const nameOf = (v: TripView, id?: string) => v.members.find((m) => m.id === id)?.name ?? '';

/** Whose money this is. All example families together have one transfer. */
function whose(v: TripView, r: Receipt, me?: string): string {
  const people = v.members.filter((m) => r.members?.includes(m.id)), examples = people.filter((m) => m.example).length, rest = people.filter((m) => !m.example).map((m) => (m.id === me ? t('you') : m.name));
  return list([...rest, ...(examples ? [examples === 1 ? t('1 example family') : t('{n} example families', { n: examples })] : [])]);
}

type Seen = Found | 'looking' | 'missing' | 'away';
/** Asks the ledger as long as the receipt is open and the entry is not there for good. */
function useLookup(signature: string | undefined, pot: string | null): [Seen, () => void] {
  const [seen, setSeen] = useState<Seen>('looking'), [round, setRound] = useState(0);
  useEffect(() => {
    if (!signature || !pot) return; let stop = false, timer = 0, tries = 0, rounds = 0, found = false; setSeen('looking');
    const look = async () => { const x = await lookUp(signature, pot); if (stop) return; const there = typeof x === 'object'; found ||= there; if (there || (!found && (++tries > 2 || x !== 'missing'))) setSeen(x); /* what was found once stays found, and a payment of this moment may not have got around to every door */ if (++rounds < 8 && (there ? !x.final : found || x === 'missing')) timer = window.setTimeout(look, 4000); };
    look(); return () => { stop = true; clearTimeout(timer); };
  }, [signature, pot, round]);
  return [seen, () => setRound(round + 1)];
}

const Part = ({ title, source, own, children }: { title: string; source: string; /** It stands in the public ledger. */ own?: boolean; children: ComponentChildren }) => <section class={`proof ${own ? 'ledger' : ''}`}><h3>{title}</h3><p class="source">{source}</p>{children}</section>;

/** One transfer into the pot or out of it. */
function Moved({ view, receipt: r, title, me, children }: { view: TripView; receipt: Receipt; title: string; me?: string; /** How the amount is made up. */ children?: ComponentChildren }) {
  const [seen, again] = useLookup(r.signature, view.potAddress), found = typeof seen === 'object' ? seen : null, right = found && found.moved === (r.kind === 'pay' ? r.cents : -r.cents), people = r.members?.length ?? 0;
  if (r.state === 'sending') return <Part title={title} source={t('Not in the public ledger yet')}><p>{t('This payment is on its way. In a few seconds you will see it here.')}</p></Part>;
  if (!r.signature) return <Part title={title} source={t('Not in the public ledger')}><p>{t('Nothing was really sent here: the demo could not use the test network then. The pot counts it all the same: it is test money.')}</p></Part>;
  return <Part own title={title} source={t('Public ledger: Solana, test version')}>
    <p class={`seen ${right ? 'yes' : ''}`} role="status">{seen === 'looking' ? t('Your browser is looking it up …')
      : seen === 'away' ? t('The ledger is not responding right now, so your browser could not look it up. Try again later.')
      : seen === 'missing' ? t('The ledger shows nothing under this number right now. Try again later.')
      : !right ? t('Careful: the entry says another amount, {there}.', { there: moved(found!.moved) })
      : found!.final ? t('Your browser has just looked it up itself: the entry is there and final.') : t('Your browser has just looked it up itself: the entry is there. In a few seconds it is final.')}{right && found!.at && <small>{t('Entered on {time}.', { time: when(found!.at) })}</small>}{!found && r.at !== undefined && <small>{t('By our own records it was sent on {time}.', { time: when(r.at) })}</small>}</p>
    {(seen === 'away' || seen === 'missing') && <button type="button" class="btn soft" onClick={again}>{t('Look again')}</button>}
    <dl class="both"><div><dt>{t('In this demo')}</dt><dd>{usd(r.cents)}</dd></div><div><dt>{found ? t('In the ledger') : t('Expected in the ledger')}</dt><dd>{moved(found && !right ? found.moved : r.cents)}</dd></div></dl>
    {(!found || right) && <p>{t('The same transfer, scaled down because test money is scarce: {usd} ÷ 10,000 = {usdc}. USDC are digital dollars.', { usd: usd(r.cents), usdc: moved(r.cents) })}</p>}
    {children}
    {r.kind === 'back' && people > 1 && <p>{me ? t('This one transfer pays back {n} people together, you among them.', { n: people }) : t('This one transfer pays back {who} together.', { who: whose(view, r) })}</p>}
    {right && found!.note && <p>{t('Note stored in the entry: “{note}”', { note: found!.note })}</p>}
    <details><summary>{t('What is this ledger?')}</summary><p>{t('Solana is a public ledger that is not ours. Everyone can read it, and no names are in it. Nobody can change an entry afterwards, not even us. Only its test version may be cleared as a whole one day.')}</p></details>
    <p><a href={`https://explorer.solana.com/tx/${r.signature}?cluster=devnet`} target="_blank" rel="noreferrer">{t('Open the entry in the ledger')}</a></p>
  </Part>;
}

/** What came from a bank card or a bank account, or went back there. */
function Bank({ receipt: r, who }: { receipt: Receipt; who?: string }) {
  const card = r.by === 'card', back = r.kind === 'back', amount = usd(r.cents), came = r.transfer?.came ?? r.cents;
  return <Part title={back ? (who ? t(card ? '{who}: back onto the bank card' : '{who}: back to the bank account', { who }) : card ? t('Back onto the bank card') : t('Back to the bank account')) : card ? t('From the bank card') : t('From the bank account')} source={r.state === 'played' ? t('Acted out') : t('Reported by the payment service Stripe, in test mode')}>
    <p>{back ? (r.state === 'played' ? t('With real money {amount} would go back to the bank account now. In this test that is only said.', { amount }) : r.state === 'sending' ? t('{amount} is on its way back.', { amount }) : r.state === 'confirmed' ? t('The payment service has told us that {amount} went back onto the test card.', { amount }) : t('It did not work. It was test money.'))
      : card ? t('The payment service has told us that the test card paid {amount}.', { amount }) : t('The payment service has told us that {amount} arrived. How much arrives you say yourself in this demo: no bank sends anything.', { amount: usd(came) })}{!back && came > r.cents && ` ${t('Only what was announced counts, {amount}. The rest goes back.', { amount })}`}</p>
    {(r.bankAt ?? (back ? r.at : undefined)) && <p>{t('Reported on {time}.', { time: when((r.bankAt ?? r.at)!) })}</p>}
    <p>{t('This part is not in the public ledger.')} {!back && r.signature && t('{amount} then went into the pot, and that transfer is in it.', { amount })}</p>
  </Part>;
}

/** The till. */
function Till({ view, purchase: p, card }: { view: TripView; purchase: Purchase; card: PublicCard }) {
  return <Part title={t('Paid at the till')} source={card.standIn ? t('Simulated by our own server') : t('Reported by the card service Vibed, in its test version')}>
    <p>{card.standIn ? t('Only in this demo: the card service had no test card left, so our server simulated this payment of {amount}.', { amount: usd(p.cents) }) : t('The card service has told us that {of} test card paid {amount}.', { of: of(nameOf(view, card.holder)), amount: usd(p.cents) })}</p>
    {p.at !== undefined && <p>{t(card.standIn ? 'Simulated on {time}.' : 'Reported on {time}.', { time: when(p.at) })}</p>}
    {!card.standIn && <p>{t('Its number there: {id}', { id: p.id })}</p>}
    <p>{t('This part is not in the public ledger: a payment by card never is.')}</p>
  </Part>;
}

interface Shown extends Proof { title: string; cents: number; who?: string; card?: PublicCard; me?: string }

/** How much of what left the pot went where: the card service takes its part of it at once. */
const makeUp = (view: TripView, r: Receipt): string => {
  const first = view.receipts.find((x) => x.kind === 'load' && x.card === r.card)?.id === r.id, onto = mostToLoad(r.cents - (first ? CARD_PRICE : 0)), fee = loadFee(onto);
  return first ? t('By our books {onto} of it went onto the card. The card service took {fee} as its fee and {card} for the card itself.', { onto: usd(onto), fee: usd(fee), card: usd(CARD_PRICE) }) : t('By our books {onto} of it went onto the card. The card service took {fee} as its fee.', { onto: usd(onto), fee: usd(fee) });
};

function Slip({ view, proof: p, onClose }: { view: TripView; proof: Shown; onClose(): void }) {
  const box = useRef<HTMLDialogElement>(null), [one, setOne] = useState<Receipt['id'] | null>(null), many = p.moved.length > 1, shown = many ? p.moved.filter((r) => r.id === one) : p.moved;
  useEffect(() => { box.current!.showModal(); }, []);
  const title = (r: Receipt) => (r.kind === 'pay' ? t('Into the pot') : toBanks(r) ? t('From the pot to the payment service') : r.kind === 'back' ? t('Back out of the pot') : t('From the pot onto the card'));
  return <dialog class="slip" ref={box} aria-labelledby="slip" onClose={onClose} onClick={(e) => { if (e.target === box.current) box.current!.close(); }}><div>
    <header><small>{t('Receipt')}</small><button type="button" class="shut" aria-label={t('Close the receipt')} onClick={() => box.current!.close()}>×</button><h2 id="slip">{p.title}</h2><p class="sum">{usd(p.cents)}</p>{p.who && <p>{p.who}</p>}</header>
    {many && !one && <><p>{t('These are {n} payments. Choose one:', { n: p.moved.length })}</p><ul class="choose">{p.moved.map((r) => <li key={r.id}><button type="button" onClick={() => setOne(r.id)}><span>{toBanks(r) ? t('By way of the payment service: {who}', { who: list((p.bank ?? []).map((b) => whose(view, b, p.me))) }) : whose(view, r, p.me) || title(r)}</span><b>{usd(r.cents)}</b></button></li>)}</ul></>}
    {many && one && <button type="button" class="btn line" onClick={() => setOne(null)}>{t('All {n} payments', { n: p.moved.length })}</button>}
    {shown.map((r) => <div key={r.id} class="parts">
      {r.by && r.kind === 'pay' && <Bank receipt={r} />}
      <Moved view={view} receipt={r} title={title(r)} me={p.me}>{r.kind === 'load' && <p>{makeUp(view, r)}</p>}{toBanks(r) && <p>{t('What goes back to bank cards and bank accounts goes by way of the payment service, all in this one transfer.')}</p>}</Moved>
      {toBanks(r) && p.bank?.map((b) => <Bank key={b.id} receipt={b} who={p.me ? undefined : whose(view, b)} />)}
    </div>)}
    {p.none && <Part title={t('From the pot onto the card')} source={t('No transfer of its own')}><p>{p.none === 'first' ? t('A card is paid together with the first money that goes onto it. That has not happened yet, so nothing has left the pot.') : p.none === 'coming' ? t('This money is on its way onto the card. Its transfer is entered as soon as it has arrived.') : p.none === 'unused' ? t('No money ever went onto this card, so nothing has left the pot for it.') : p.none === 'never' ? t('No transfer was entered for this: the card service never told us that the money had arrived.') : p.none === 'rest' ? t('This is left from the money for an earlier payment. The transfer is in the receipt there.') : t('The money for this was on the card already.')}</p></Part>}
    {p.purchase && p.card && <Till view={view} purchase={p.purchase} card={p.card} />}
    <button type="button" class="btn soft" onClick={() => box.current!.close()}>{t('Close')}</button>
  </div></dialog>;
}

const Tap = ({ view, proof }: { view: TripView; proof: Shown }) => {
  const [open, setOpen] = useState(false), latest = useContext(Latest), now = latest?.code === view.code ? latest : view, fresh = (all?: Receipt[]) => all?.map((r) => now.receipts.find((x) => x.id === r.id) ?? r);
  return <><button type="button" class="check-it" onClick={() => setOpen(true)}><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="M12.7 12.7L18 18" /></svg>{t('Check it yourself')}</button>{open && <Slip view={now} proof={{ ...proof, moved: fresh(proof.moved)!, bank: fresh(proof.bank) }} onClose={() => setOpen(false)} />}</>;
};

/** Beside one line of the list. */
export function Check({ view, i, text, by }: { view: TripView; i: number; /** What the line says. */ text: string; by?: string }) {
  const latest = useContext(Latest), e = view.entries[i], then = e && proofOf(view, i); if (!then) return null; const proof = latest?.code === view.code ? caughtUp(then, e, view, latest) : then; const card = view.cards.find((c) => c.id === e.card);
  return <Tap view={view} proof={{ title: text, cents: Math.abs(e.cents), who: by, ...proof, card }} />;
}
/** The same for the last bill of a card, on the phone it was paid with. */
export const CheckBill = ({ view, card }: { view: TripView; card: PublicCard }) => { const i = view.entries.findLastIndex((e) => e.kind === 'bill' && e.card === card.id); return i < 0 ? null : <Check view={view} i={i} text={said(view.entries[i].merchant!)} by={t('paid by {name}', { name: to(nameOf(view, card.holder)) })} />; };
/** Beside what somebody has paid in or got back themselves. */
export function CheckOwn({ view, me, kind, cents }: { view: TripView; me: string; kind: 'pay' | 'back'; cents: number }) {
  const mine = view.receipts.filter((r) => r.kind === kind && r.members?.includes(me)), bank = mine.filter((r) => r.by), moved = kind === 'pay' ? mine.filter((r) => r.state === 'confirmed' || r.state === 'offline') : [...mine.filter((r) => !r.by), ...view.receipts.filter((r) => bank.length && toBanks(r))]; if (!moved.length) return null;
  return <Tap view={view} proof={{ title: kind === 'pay' ? t('You have paid in') : t('Back to you'), cents, moved, bank, me }} />;
}
