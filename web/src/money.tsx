// What the trip of the example costs each family, and how families without digital dollars would pay in.
// The amounts are worked out with the rules of the app. What is not built yet says so.
import type { ComponentChildren } from 'preact';
import { CARD_PRICE, LOAD_FEE_PERCENT } from '../../src/core/ledger.ts';
import { addedForCard, addedForTransfer, BACK, CARD_FEE, TRANSFER_FEE, COMPANIONS, COSTS, EACH, FAMILIES, ONE_CARD_COSTS, SPENT, WHOLE_COSTS } from '../../src/core/example.ts';
import { lang, t, usd } from './i18n.ts';


const number = (n: number) => String(n).replace('.', lang === 'de' ? ',' : '.');

const Part = ({ kind, text, cents }: { kind: 'trip' | 'costs' | 'back'; text: string; cents: number }) => <div><span><i class={`dot ${kind}`} />{text}</span><span>{usd(cents)}</span></div>;

const Costs = () => <article class="sheet">
  <h3>{t('What does it cost each family?')}</h3>
  <p>{t('In the example {n} families pay in {each} each. This is where the money of one family goes:', { n: FAMILIES, each: usd(EACH) })}</p>
  <div class="bar" aria-hidden="true">{([['trip', SPENT], ['costs', COSTS], ['back', BACK]] as const).map(([kind, cents]) => <i key={kind} class={kind} style={{ flexGrow: cents }} />)}</div>
  <div class="tally">
    <Part kind="trip" text={t('Accommodation and bus')} cents={SPENT} />
    <Part kind="costs" text={t('Cards and fees')} cents={COSTS} />
    <Part kind="back" text={t('Left over, goes back')} cents={BACK} />
  </div>
  <p class="how">{t('Cards and fees for the whole class: {all}. The card service takes {card} once for each of the {n} teachers’ cards, and {percent}% whenever money goes from the pot onto a card, before a bill is paid. With only one card it is about {one} for each family.', { all: usd(WHOLE_COSTS), n: COMPANIONS.length, card: usd(CARD_PRICE), percent: LOAD_FEE_PERCENT, one: usd(ONE_CARD_COSTS) })} {t('With real money small bank fees come on top, which are listed below, and the fee for paying in.')}</p>
  <div class="for-it"><b>{t('Sending the money to a teacher costs nothing. What is better with the pot?')}</b><ul>
    <li>{t('The money belongs to the trip. It is not in a teacher’s own account.')}</li>
    <li>{t('Every family sees on the phone what is paid, as soon as it is paid.')}</li>
    <li>{t('Several teachers can pay, and what is left goes back to everyone with one tap. Here in the demo all of this works with test money.')}</li>
  </ul></div>
</article>;

const Step = ({ n, built, children }: { n: number; built?: boolean; children: ComponentChildren }) => <li class={built ? 'built' : ''}><b class="n">{n}</b><p>{children}</p><small>{built ? t('works in this demo, with test money') : t('planned')}</small></li>;

const WayIn = () => <article class="sheet">
  <h3>{t('How would families pay in with real money?')}</h3>
  <p>{t('In this demo you pay with a test card, by bank transfer to a test account, or with test USDC. With real money and a bank card it is meant to go like this:')}</p>
  <ol class="way">
    <Step n={1} built>{t('The family pays by bank card.')}</Step>
    <Step n={2}>{t('A payment service changes that into digital dollars, called USDC. It asks the family once for details such as name and address, and its fee comes on top.')}</Step>
    <Step n={3} built>{t('The digital dollars arrive in the pot, and everybody sees it.')}</Step>
  </ol>
  <p class="how">{t('Step 2 is not built yet: here the demo puts the same amount of test money into the pot. What is left goes back onto the card at the end. Who pays with USDC does not need step 2: theirs are digital dollars already. Nobody can use this with real money yet.')}</p>
</article>;

const Fees = () => <article class="sheet">
  <h3>{t('What would paying in cost with real money?')}</h3>
  <p>{t('For a part of {each}:', { each: usd(EACH) })}</p>
  <dl class="tally fees">
    <div><dt>{t('By bank card')}<small>{t('{percent}% of what is charged and {fixed}, to the payment service. Changing it into digital dollars comes on top.', { percent: number(CARD_FEE.percent), fixed: usd(CARD_FEE.fixed) })}</small></dt><dd>{usd(addedForCard(EACH))}</dd></div>
    <div><dt>{t('By bank transfer')}<small>{t('{percent}% of what is transferred, at most {most}, to the payment service. Changing it into digital dollars comes on top.', { percent: number(TRANSFER_FEE.percent), most: usd(TRANSFER_FEE.most) })}</small></dt><dd>{usd(addedForTransfer(EACH))}</dd></div>
    <div><dt>{t('With USDC')}<small>{t('to the network that moves the money')}</small></dt><dd>{t('under a cent')}</dd></div>
  </dl>
  <p class="how">{t('Whoever pays in bears that on top of their part, so that the whole part arrives in the pot. The costs of the cards above stay the same. Prices of Stripe for the United States and of the Solana network, in January 2027. In this demo nobody is charged anything.')}</p>
</article>;

export const Money = () => <section class="money-in" aria-labelledby="money-in">
  <h2 id="money-in">{t('What it costs, and how the money gets in')}</h2>
  <div class="sheets"><Costs /><WayIn /><Fees /></div>
</section>;
