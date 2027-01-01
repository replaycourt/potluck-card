// The start page: what this is, how it works in three pictures, two phones, what it costs, questions.
// All amounts come from the example (src/core/example.ts), which is worked out with the rules of the app.
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { BACK, BUS, COMPANIONS, COSTS, EACH, FAMILIES, HOTEL, REST, SPENT, TRIP, WHOLE_COSTS } from '../../src/core/example.ts';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { CardFace } from './card.tsx';
import { exact, page, t, to, usd } from './i18n.ts';
import { Ask, Shell, Start } from './site.tsx';
import classThree from './pictures/class-three.webp';
import classTwo from './pictures/class-two.webp';
import classWide from './pictures/class-wide.webp';
import stepOne from './pictures/step-1.webp';
import stepThree from './pictures/step-3.webp';
import stepTwo from './pictures/step-2.webp';
import './home.css';

const WEBER = COMPANIONS[0]!, KLEIN = COMPANIONS[1]!, ALL = FAMILIES * EACH;

const Opening = () => <section class="opening">
  <div class="wrap">
    <div class="opening-words">
      <h1><span>{t('Everyone pays in.')}</span> <span>{t('Everyone sees where it goes.')}</span></h1>
      <p class="lead">{t('One pot for the class trip. The teachers pay from it by card, and what is left goes back.')}</p>
      <div class="buttons"><a class="button" href={page('/new')}>{t('Start a trip')}</a><a class="button button-line" href={page('/how')}>{t('See how it works')}</a></div>
      <p class="opening-who">{t('Teachers start the trip. Families get a link from them.')}</p>
    </div>
    <div class="opening-card"><CardFace look="loaded" holder={t(WEBER)} last4="4242" label={t('The payment card of Ms Weber, a test card. Its picture shows 24 sails on the sea and a yellow bus.')} /></div>
  </div>
  <picture>
    <source media="(max-width: 640px)" srcset={classThree} />
    <source media="(max-width: 900px)" srcset={classTwo} />
    <img class="opening-class" src={classWide} fetchpriority="high" alt={t('Class 7b from behind: 24 children sit on the quay and look out over the sea early in the morning, with a teacher on each side. The one on the right holds her phone, with the card on its screen.')} />
  </picture>
</section>;

const Sum = ({ what, cents }: { what: string; cents: number }) => <p class="row"><span>{what}</span><b class="num">{exact(cents)}</b></p>;
const Step = ({ n, title, words, picture, alt, on, children }: { n: number; title: string; words: string; picture: string; alt: string; /** What stands on the phone in the picture. */ on?: ComponentChildren; /** The amounts. */ children: ComponentChildren }) => <li class="step">
  <div class="step-picture"><img src={picture} alt={alt} width="1280" height="1120" loading="lazy" />{on}</div>
  <div class="step-words"><h3><span>{n}</span>{title}</h3><p>{words}</p></div>
  <div class="step-sums">{children}</div>
</li>;

const Steps = () => <section class="how-short"><div class="wrap">
  <h2>{t('This is how it works.')}</h2>
  <ol class="steps">
    <Step n={1} title={t('Families pay in')} words={t('They open a link or scan a QR code and pay by bank card on their phone. No app, no account.')} picture={stepOne} alt={t('In the morning at the kitchen table: a girl holds up a letter with a QR code, and her mother scans it with her phone. The backpack is packed.')}>
      <Sum what={t('From each family')} cents={EACH} /><Sum what={t('In the pot')} cents={ALL} />
    </Step>
    <Step n={2} title={t('Teachers pay the bills')} words={t('The teachers who go along have a card on their phone. Before paying, they move the amount of the bill from the pot onto the card.')} picture={stepTwo} alt={t('At noon at the reception of the hostel: the teacher holds her phone with the card to the card terminal, and the host waits. A boy sits there with a football. At the open door two children stand arm in arm, and one of them points to the yellow bus by the sea.')}>
      <Sum what={t(HOTEL.merchant)} cents={-HOTEL.cents} /><Sum what={t(BUS.merchant)} cents={-BUS.cents} /><Sum what={t('Cards and fees')} cents={-WHOLE_COSTS} />
    </Step>
    <Step n={3} title={t('The rest goes back')} words={t('Every family gets its part back.')} picture={stepThree} alt={t('In the evening in front of the house: mother and daughter hug, the bus drives off. The mother’s phone shows a green tick.')} on={<p class="on-phone" aria-hidden="true">+{exact(BACK)}</p>}>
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

const Line = ({ cents, what, small }: { cents: number; what: string; small?: string }) => <div><dt>{what}{small && <small>{small}</small>}</dt><dd class="num">{exact(cents)}</dd></div>;

const Costs = () => <section class="costs-of-one" id="costs"><div class="wrap">
  <div>
    <h2>{t('Where {amount} goes.', { amount: usd(EACH) })}</h2>
    <p class="lead">{t('The statement for one family, when the trip is over.')}</p>
  </div>
  <dl class="statement">
    <Line cents={SPENT} what={t('Accommodation and bus')} />
    <Line cents={COSTS} what={t('Cards and fees')} small={t('A card costs {card} once. Moving the amount of a bill onto the card costs {percent}%.', { card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT })} />
    <Line cents={BACK} what={t('Back to the family')} />
    <Line cents={EACH} what={t('Paid in')} />
  </dl>
</div></section>;

const Questions = () => <section class="questions" id="questions"><div class="wrap">
  <h2>{t('Questions')}</h2>
  <div>
    <Ask q={t('Is this real money?')}>{t('No, this is a demo with test money. Families pay in with a test card that is filled in already, or with one tap. The amounts are in dollars because the test cards are.')}</Ask>
    <Ask q={t('Who is behind this?')}>{t('A project for the Vibed Hackathon by replaycourt, not a company. There is no real money here, so nobody holds any.')}</Ask>
    <Ask q={t('What if a phone gets lost?')}>{t('The other teacher freezes the card with one tap, and then it takes nothing more from the pot. Only what was fetched for a bill is on it.')}</Ask>
    <Ask q={t('What if a child is not part of an outing?')}>{t('Then the family does not pay for it. The payment says, for example, “without Mark and Emil”, and the others share the bill.')}</Ask>
    <Ask q={t('Do the families need an app?')}>{t('No. They open a link or scan a QR code, without an app and without an account.')}</Ask>
    <Ask q={t('Is it only for school classes?')}>{t('No. It also works for friends on holiday, or for a club on its way to a match.')}</Ask>
    <Ask q={t('Which services does the demo use?')}>{t('Cards, payments and pots run in the test versions of other services, which are made for trying things out. In technical words: virtual cards from the Vibed Cards API (sandbox), payments by bank card through Stripe (test mode), and every pot is an account with Circle’s test USDC on Solana devnet.')}</Ask>
    <Ask q={t('What is real here, and what is acted out?')}>{t('The pot, the cards and the list really work, in test versions; the money, the families and the card terminal at the till are acted out.')} <a href={page('/real')}>{t('See it all in detail')}</a></Ask>
  </div>
</div></section>;

export function Home() {
  // The page is drawn after it is loaded, so a link to a place on it has to be followed here.
  useEffect(() => { if (/^#\w+$/.test(location.hash)) document.getElementById(location.hash.slice(1))?.scrollIntoView(); }, []);
  return <Shell><Opening /><Steps /><Phones /><Costs /><Questions /><Start /></Shell>;
}
