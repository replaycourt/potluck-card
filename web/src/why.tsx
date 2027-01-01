// Why somebody would pay for a trip this way: the four strongest reasons, each with what it is like today,
// what it is like here, and a piece of the app that shows it. All amounts are those of the example, and only of bills that are in it: so they add up to what comes back.
import type { ComponentChildren } from 'preact';
import { BACK, BUS, FAMILIES, HOTEL } from '../../src/core/example.ts';
import { Card } from './card.tsx';
import { t, to, usd } from './i18n.ts';

const Reason = ({ title, today, here, children }: { title: string; today: string; here: string; /** The piece of the app. */ children: ComponentChildren }) => <article class="reason">
  <div class="piece" aria-hidden="true">{children}</div>
  <h3>{title}</h3>
  <p class="today"><b>{t('Today')}</b>{today}</p>
  <p class="here-now"><b>{t('With Potluck Card')}</b>{here}</p>
</article>;

export const Why = () => <section class="why" aria-labelledby="why">
  <h2 id="why">{t('Four good reasons for this card')}</h2>
  <div class="reasons">
    <Reason title={t('No teacher lays out the money')} today={t('A teacher pays {amount} for everyone and then runs after {n} families.', { amount: usd(HOTEL.cents), n: FAMILIES })} here={t('The families pay in first. The card pays for the accommodation straight from the pot.')}>
      <Card look="loaded" amount={usd(HOTEL.cents)} holder={t('Ms Weber')} label="">{t('ready to pay')}</Card>
    </Reason>
    <Reason title={t('Everybody sees where the money goes')} today={t('After the trip there is a bag full of receipts, and somebody has to explain them.')} here={t('{amount} for the bus: every family sees it on the phone while Mr Klein is still standing at the bus.', { amount: usd(BUS.cents) })}>
      <ul class="feed list"><li class="fresh"><p><span>{t('Bus')}</span><span>−{usd(BUS.cents)}</span></p><small>{t('paid by {name}', { name: to(t('Mr Klein')) })}</small></li></ul><p class="tag">{t('On all {n} phones at once', { n: FAMILIES })}</p>
    </Reason>
    <Reason title={t('A lost phone is not a lost class fund')} today={t('The cash for everyone is in one bag. When it is gone, everything is gone.')} here={t('Only what was fetched for a bill is on the card. Mr Klein freezes it with one tap, and then it takes nothing more from the pot.')}>
      <Card look="frozen" amount={usd(HOTEL.cents)} holder={t('Ms Weber')} label="">{t('frozen')}</Card>
    </Reason>
    <Reason title={t('What is left goes back to everyone')} today={t('Small change for {n} families, counted by hand. Or it just stays in the class fund.', { n: FAMILIES })} here={t('One tap at the end, and every family has {amount} back.', { amount: usd(BACK) })}>
      <p class="home"><span>{t('Back')}</span><strong>{usd(BACK)}</strong></p><p class="tag">{t('Every family the same')}</p>
    </Reason>
  </div>
  <p class="also">{t('The same reasons hold for friends on holiday, for a club on its way to an away game, or for a joint present. Then everyone who pays in can take a card.')}</p>
</section>;
