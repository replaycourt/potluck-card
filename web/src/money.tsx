// What the trip of the example costs each family, and how families without digital dollars would pay in.
// The amounts are worked out with the rules of the app. What is not built yet says so.
import type { ComponentChildren } from 'preact';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { BACK, BUS, COMPANIONS, COSTS, EACH, FAMILIES, HOTEL, SPENT, WHOLE_COSTS } from '../../src/core/example.ts';
import { t, usd } from './i18n.ts';

/** What it would be for each family if only one of the two took a card. */
const ONE_CARD = Math.round((WHOLE_COSTS - CARD_PRICE) / FAMILIES);

const Part = ({ kind, text, cents }: { kind: 'trip' | 'costs' | 'back'; text: string; cents: number }) => <div><span><i class={`dot ${kind}`} />{text}</span><span>{usd(cents)}</span></div>;

const Costs = () => <article class="sheet">
  <h3>{t('What does it cost each family?')}</h3>
  <p>{t('This is where the {each} of a family go in the example:', { each: usd(EACH) })}</p>
  <div class="bar" aria-hidden="true">{([['trip', SPENT], ['costs', COSTS], ['back', BACK]] as const).map(([kind, cents]) => <i key={kind} class={kind} style={{ flexGrow: cents }} />)}</div>
  <div class="tally">
    <Part kind="trip" text={t('Accommodation and bus')} cents={SPENT} />
    <Part kind="costs" text={t('Cards and fees')} cents={COSTS} />
    <Part kind="back" text={t('Back to the family')} cents={BACK} />
  </div>
  <p class="how">{t('For the whole class that is {all}: {n} cards at {card}, and {percent}% of {bills} for fetching the money. With only one card it is about {one} for each family.', { all: usd(WHOLE_COSTS), n: COMPANIONS.length, card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT, bills: usd(HOTEL.cents + BUS.cents), one: usd(ONE_CARD) })} {t('With real cards the bank behind them takes small fees as well; they are listed below.')}</p>
  <div class="for-it"><b>{t('What the class gets for that')}</b><ul>
    <li>{t('No teacher lays out {amount}.', { amount: usd(HOTEL.cents + BUS.cents) })}</li>
    <li>{t('Nobody collects, carries or counts cash.')}</li>
    <li>{t('Nobody has to explain receipts: every family has seen every payment.')}</li>
  </ul></div>
</article>;

const Step = ({ n, built, children }: { n: number; built?: boolean; children: ComponentChildren }) => <li class={built ? 'built' : ''}><b class="n" aria-hidden="true">{n}</b><p>{children}</p><small>{built ? t('works here, with test money') : t('planned')}</small></li>;

const WayIn = () => <article class="sheet">
  <h3>{t('How would families pay in with real money?')}</h3>
  <p>{t('Most families have a bank card, but no digital dollars. A payment service can turn one into the other:')}</p>
  <ol class="way">
    <Step n={1}>{t('The family pays by bank card, Apple Pay or Google Pay.')}</Step>
    <Step n={2}>{t('The payment service turns that into USDC, digital dollars. It asks the family once who they are, and takes a fee of its own.')}</Step>
    <Step n={3} built>{t('The USDC land in the pot, and everybody sees it.')}</Step>
  </ol>
  <p class="how">{t('Steps 1 and 2 are not built yet, and neither is the way back to a bank account. Until then families would need USDC of their own. In this demo one tap pays in test money.')}</p>
</article>;

export const Money = () => <section class="money-in" aria-labelledby="money-in">
  <h2 id="money-in">{t('What it costs, and how the money gets in')}</h2>
  <div class="sheets"><Costs /><WayIn /></div>
</section>;
