// The start page: what this is, how it works in three pictures, two phones, what it is good for and why, what it costs, questions.
// All amounts come from the example (src/core/example.ts), which is worked out with the rules of the app.
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { BACK, BUS, COMPANIONS, COSTS, EACH, FAMILIES, HOTEL, REST, SPENT, TRIP, WHOLE_COSTS } from '../../src/core/example.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { CardFace } from './card.tsx';
import { moved } from './check.tsx';
import { exact, page, t, to, usd } from './i18n.ts';
import { Ask, Shell, Start } from './site.tsx';
import { Uses } from './uses.tsx';
import { Why } from './why.tsx';
import classWide from './pictures/class-wide.webp';
import stepOne from './pictures/step-1.webp';
import stepTwo from './pictures/step-2.webp';
import stepThree from './pictures/step-3.webp';
import './home.css';

const WEBER = COMPANIONS[0]!, KLEIN = COMPANIONS[1]!, ALL = FAMILIES * EACH;

const Opening = () => <section class="opening">
  <div class="wrap">
    <div class="opening-words">
      <h1><span>{t('Everyone pays in.')}</span> <span>{t('Everyone sees where it goes.')}</span></h1>
      <p class="lead">{t('One pot for every group whose expenses are handled centrally. Whoever pays has a card, and what is left goes back.')}</p>
      <div class="buttons"><a class="button" href={page('/new')}>{t('Start a pot')}</a><a class="button button-line" href={page('/how')}>{t('See how it works')}</a></div>
      <p class="opening-who">{t('One person starts the pot, all others get a link. Our example: class 7b goes to the sea.')}</p>
    </div>
    <div class="opening-card"><CardFace look="loaded" holder={t(WEBER)} last4="7796" label={t('The payment card of Ms Weber, a test card. Its picture shows sails on the sea at sunset and a yellow bus.')} /></div>
  </div>
  <img class="opening-class" src={classWide} alt={t('Class 7b from behind: the children sit side by side on the quay and look out over the sea early in the morning.')} />
</section>;

const Sum = ({ what, cents }: { what: string; cents: number }) => <p class="row"><span>{what}</span><b class="num">{exact(cents)}</b></p>;
const Step = ({ n, title, words, picture, alt, children }: { n: number; title: string; words: string; picture: string; alt: string; /** The amounts. */ children: ComponentChildren }) => <li class="step">
  <div class="step-picture"><img src={picture} alt={alt} width="768" height="672" loading="lazy" /></div>
  <div class="step-words"><h3><span>{n}</span>{title}</h3><p>{words}</p></div>
  <div class="step-sums">{children}</div>
</li>;

const Steps = () => <section class="how-short"><div class="wrap">
  <h2>{t('This is how it works.')}</h2>
  <p class="lead">{t('Class 7b and its trip to the sea as an example.')}</p>
  <ol class="steps">
    <Step n={1} title={t('Families pay in')} words={t('They open a link or scan a QR code and pay on their phone: by bank card, by bank transfer or with digital dollars (USDC). No app, no account.')} picture={stepOne} alt={t('Breakfast in the morning: a girl holds up the letter with the QR code, and her mother has her phone ready.')}>
      <Sum what={t('From each family')} cents={EACH} /><Sum what={t('In the pot')} cents={ALL} />
    </Step>
    <Step n={2} title={t('Teachers pay the bills')} words={t('The teachers who go along have a card on their phone. Before paying, they move the amount of the bill from the pot onto the card.')} picture={stepTwo} alt={t('At the counter of the hostel: the teacher pays with her phone, and the innkeeper looks on. Outside, two children look at the sea, and the yellow bus waits.')}>
      <Sum what={t(HOTEL.merchant)} cents={-HOTEL.cents} /><Sum what={t(BUS.merchant)} cents={-BUS.cents} /><Sum what={t('Cards and fees')} cents={-WHOLE_COSTS} />
    </Step>
    <Step n={3} title={t('The rest goes back')} words={t('Every family gets its part back.')} picture={stepThree} alt={t('Home again in the evening: mother and daughter hug each other at the door, and the yellow bus drives past in the sunset.')}>
      <Sum what={t('Left over')} cents={REST} /><Sum what={t('To each family')} cents={BACK} />
    </Step>
  </ol>
</div></section>;

const Row = ({ what, cents, small, fresh }: { what: string; cents: number; small?: string; fresh?: boolean }) => <li class={fresh ? 'is-new' : ''}><p class="row"><span>{what}</span><span class="num">{exact(cents)}</span></p>{small && <small>{small}</small>}</li>;

const Phones = () => <section class="phones"><div class="wrap">
  <div class="phones-words">
    <h2>{t('One pays. Everybody sees it.')}</h2>
    <p class="lead">{t('Only the teachers who go along can pay. Each payment is on all {n} phones at once.', { n: FAMILIES })}</p>
  </div>
  <div class="phones-pair">
  <figure>
    <figcaption>{t('Mr Klein has paid for the bus')}</figcaption>
    <div class="phone">
      <p class="row phone-head"><b>{t('Your card')}</b><small>{t(KLEIN)}</small></p>
      <div class="phone-card"><CardFace look="loaded" holder={t(KLEIN)} last4="1881" label={t('The payment card of Mr Klein, a test card.')} />
        <p class="card-slip"><b class="num">{usd(BUS.cents)}</b><span><svg aria-hidden="true"><use href="#pc-loaded" /></svg>{t('paid')}</span></p></div>
      <div class="card-moves">
        <p class="row"><span>{t('From the pot onto the card')}</span><span class="num">{exact(BUS.cents)}</span></p>
        <p class="row"><span>{t('Bus paid')}</span><span class="num">{exact(-BUS.cents)}</span></p>
      </div>
      <div class="other-card">
        <p>{t('Has Ms Weber lost her phone? You can freeze her card.')}</p>
        <p class="other-card-freeze">{t('Freeze Ms Weber’s card')}</p>
      </div>
    </div>
  </figure>
  <figure>
    <figcaption>{t('{n} families see it at once', { n: FAMILIES })}</figcaption>
    <div class="phone">
      <p class="row phone-head"><b>{t(TRIP)}</b></p>
      <div class="pot"><span>{t('In the pot')}</span><b class="num">{usd(REST)}</b><div class="pot-level"><i style={{ width: `${(100 * REST) / ALL}%` }} /></div></div>
      <ul class="payments">
        <Row fresh what={t(BUS.merchant)} cents={-BUS.cents} small={t('paid by {name}', { name: to(t(KLEIN)) })} />
        <Row what={t('Card for {name}', { name: to(t(KLEIN)) })} cents={-CARD_PRICE} />
        <Row what={t(HOTEL.merchant)} cents={-HOTEL.cents} small={t('paid by {name}', { name: to(t(WEBER)) })} />
        <Row what={t('Card for {name}', { name: to(t(WEBER)) })} cents={-CARD_PRICE} />
        <Row what={t('Fees')} cents={-(WHOLE_COSTS - COMPANIONS.length * CARD_PRICE)} small={t('{percent}% of both bills', { percent: LOAD_FEE_PERCENT })} />
        <Row what={t('{n} families', { n: FAMILIES })} cents={ALL} small={t('paid in, {amount} each', { amount: usd(EACH) })} />
      </ul>
      <p class="row payments-sum"><span>{t('In the pot')}</span><span class="num">{exact(REST)}</span></p>
    </div>
  </figure>
  </div>
</div></section>;

/** What "Check it yourself" is good for, with the receipt of the example beside it. */
const Trust = () => <section class="trust" id="check"><div class="wrap">
  <div>
    <h2>{t('Check it instead of believing it.')}</h2>
    <p class="lead">{t('Next to every payment it says “Check it yourself”. One tap shows the receipt, and your own browser looks the payment up in Solana, a public ledger that is not ours.')}</p>
    <ul>
      <li>{t('The families see that the money really is in the pot. They do not have to take the teachers’ word for it, or ours.')}</li>
      <li>{t('The teachers can show for every amount when it left the pot, without a shoebox of receipts.')}</li>
      <li>{t('Nobody can change an entry afterwards, not even us.')}</li>
    </ul>
    <p class="small-print">{t('What is paid at the till is reported by the card service. The receipt says so.')}</p>
    <a class="button" href={page('/how')}>{t('Try it in the example')}</a>
  </div>
  <figure><figcaption>{t('Example of a receipt')}</figcaption><div class="slip-example">
    <small>{t('Receipt')}</small><p class="slip-title">{t('Paid in')}</p><p class="sum num">{usd(ALL)}</p><p>{t('{n} example families', { n: FAMILIES })}</p>
    <div class="proof ledger"><p class="slip-part">{t('Into the pot')}</p><p class="source">{t('Public ledger: Solana, test version')}</p><p class="seen yes">{t('The entry is there and final.')}</p>
      <dl class="both"><div><dt>{t('In this demo')}</dt><dd>{usd(ALL)}</dd></div><div><dt>{t('In the ledger')}</dt><dd>{moved(ALL)}</dd></div></dl>
      <p>{t('The same transfer, scaled down because test money is scarce: {usd} ÷ 10,000 = {usdc}. USDC are digital dollars.', { usd: usd(ALL), usdc: moved(ALL) })}</p></div>
  </div></figure>
</div></section>;

const Line = ({ cents, what, small }: { cents: number; what: string; small?: string }) => <div><dt>{what}{small && <small>{small}</small>}</dt><dd class="num">{exact(cents)}</dd></div>;

const Costs = () => <section class="costs-of-one" id="costs"><div class="wrap">
  <div>
    <h2>{t('Where {amount} goes.', { amount: usd(EACH) })}</h2>
    <p class="lead">{t('The statement for one family, when the trip is over.')}</p>
  </div>
  <dl class="statement">
    <Line cents={EACH} what={t('Paid in')} />
    <Line cents={-SPENT} what={t('Accommodation and bus')} />
    <Line cents={-COSTS} what={t('Cards and fees')} small={t('A card costs {card} once. Moving the amount of a bill onto the card costs {percent}%.', { card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT })} />
    <Line cents={BACK} what={t('Back to the family')} />
  </dl>
</div></section>;

const Questions = () => <section class="questions" id="questions"><div class="wrap">
  <h2>{t('Questions')}</h2>
  <div>
    <Ask q={t('Is this real money?')}>{t('No, this is a demo with test money. Families pay in with a test card that is filled in already, by bank transfer to a test account, or with test USDC, digital dollars. The amounts are in dollars because the test cards are.')}</Ask>
    <Ask q={t('Who is behind this?')}>{t('A project for the Vibed Hackathon by replaycourt, not a company. There is no real money here, so nobody holds any.')}</Ask>
    <Ask q={t('What if a phone gets lost?')}>{t('The other teacher freezes the card with one tap, and then it takes nothing more from the pot. Only what was fetched for a bill is on it. If only one person pays the bills, nobody else can do that: so better let two.')}</Ask>
    <Ask q={t('What if a child is not part of an outing?')}>{t('Then the family does not pay for it. The payment says, for example, “without Mark and Emil”, and the others share the bill.')}</Ask>
    <Ask q={t('Do the families need an app?')}>{t('No. They open a link or scan a QR code, without an app and without an account.')}</Ask>
    <Ask q={t('Which services does the demo use?')}>{t('Cards, payments and pots run in the test versions of other services, which are made for trying things out. In technical words: virtual cards from the Vibed Cards API (sandbox), payments by bank card and bank transfer through Stripe (test mode), and every pot is an account with Circle’s test USDC on Solana devnet.')}</Ask>
    <Ask q={t('What is real here, and what is acted out?')}>{t('The pot, the cards and the list really work, in test versions; the money, the families and the card terminal at the till are acted out.')} <a href={page('/real')}>{t('See it all in detail')}</a></Ask>
  </div>
</div></section>;

export function Home() {
  // The page is drawn after it is loaded, so a link to a place on it has to be followed here.
  useEffect(() => { if (/^#\w+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, []);
  return <Shell><Opening /><Steps /><Phones /><Trust /><Uses /><Why /><Costs /><Questions /><Start /></Shell>;
}
