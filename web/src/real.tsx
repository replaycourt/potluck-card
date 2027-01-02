// What is real in this demo and what is acted out, what a trip costs, and the questions people ask: everything that is too much for the start page.
import { CARD_PRICE, LOAD_FEE_PERCENT, MAX_PAY, MIN_FIRST_LOAD, MIN_LOAD } from '../../src/core/ledger.ts';
import { FAMILIES } from '../../src/core/example.ts';
import { lang, t, usd } from './i18n.ts';
import { Money } from './money.tsx';
import { Ask, Start } from './site.tsx';

export const Real = () => <>
  <section class="facts">
    <h1>{t('What is real here, and what is acted out')}</h1>
    <div class="real">
      <div><h3>{t('Real')}</h3><ul>
        <li>{t('The pot itself: everything you do happens on our server, and every phone that shares the pot sees it.')}</li>
        <li>{t('The cards. They are test cards from Vibed, a card service, and are made, loaded, used and frozen with the same commands as cards with real money. If Vibed has given out all its test cards, our own server imitates one, and the page says so. (For experts: Vibed Cards API, sandbox.)')}</li>
        <li>{t('Paying by bank card, and what goes back onto it. Both go through Stripe, a payment service, in its test mode. The card is one of its test cards and filled in already, so nobody types in their own by mistake.')}</li>
        <li>{t('The way of the money into the pot and back. These are real transfers in a network for digital money, but in its test version, with money that is worth nothing. Anyone who pays in with USDC on their own phone signs there, with a key that never leaves it. For all example families together there is one payment in and one back. If that network is down, the page says so. Beside every payment you can tap “Check it yourself”: then your browser asks that network directly, without our server. (For experts: Circle’s test USDC on Solana devnet, one ten-thousandth of the amount shown.)')}</li>
      </ul></div>
      <div><h3>{t('Acted out')}</h3><ul>
        <li>{t('The money. It is test money and worth nothing.')}</li>
        <li>{t('The way of a bank transfer. The account and the reference come from the test mode of Stripe. But no bank sends anything: you say yourself how much arrives, and what goes back to the bank is only said.')}</li>
        <li>{t('What lies between the bank card and the pot. With real money a payment service has to change it into digital dollars, as shown below. Here the demo puts the same amount of test money into the pot.')}</li>
        <li>{t('The card terminal at the till. Here you only press “Pay now”.')}</li>
        <li>{t('The names of the {n} example families, of Ms Weber and of Mr Klein. Nobody is behind them.', { n: FAMILIES })}</li>
        <li>{t('The waiting. With a real card fetched money is usually there after about a minute, now and then only after an hour, and from {large} on the card service checks it by hand first. So for a large bill it is best fetched well ahead.', { large: usd(80000) })}</li>
      </ul></div>
    </div>
  </section>
  <Money />
  <section class="questions"><div class="wrap">
    <h2>{t('Good questions')}</h2>
    <div>
      <Ask q={t('Who can pay?')}>{t('Only the people chosen for it, each with a card of their own. All the others pay in and see every payment. Among friends you can also let everyone pay.')}</Ask>
      <Ask q={t('Where does a card come from?')}>{t('You tap “I take a card”. It is paid from the pot, {card} once for each card, and the card service Vibed makes it as soon as the first money is fetched onto it.', { card: usd(CARD_PRICE) })}</Ask>
      <Ask q={t('How does money get onto it?')}>{t('You fetch it from the pot, as much as the bill is. The card service takes {percent}% for that, also from the pot. After paying, the card is empty again. Only small bills leave something on it for the next one: the card service puts at least {first} on a new card, and at least {later} at a time after that. From a card there is no way back into the pot.', { percent: LOAD_FEE_PERCENT, first: usd(MIN_FIRST_LOAD), later: usd(MIN_LOAD) })}</Ask>
      <Ask q={t('What if the pot is not enough?')}>{t('The page says how big a bill it is still enough for. Everyone can pay in more at any time, {max} each in all at most.', { max: usd(MAX_PAY) })}</Ask>
      <Ask q={t('What if a bank transfer is too small, too large or too late?')}>{t('Exactly what was announced counts, once, as soon as all of it is there. Until then everyone sees that it is on its way, and the pot does not count it. Whatever comes beyond that, twice, or after the pot was closed, goes back to the account it came from.')}</Ask>
      <Ask q={t('What if somebody stays behind?')}>{t('Before a bill is paid, whoever pays it taps who is not part of it. On a class trip, say, a child is ill and stays at the hostel while the others go to the museum. Then the others share that bill. Nobody is asked for a reason.')}</Ask>
      <Ask q={t('Where is the money?')}>{t('In a digital account of its own, only for this pot, which the page keeps. From there it only goes onto the cards of those who pay the bills, or back to everyone. Everyone can look up what is in it at any time.')}</Ask>
      <Ask q={t('What would a real card cost on top?')}>{t('With a real card the bank behind it takes small fees from the card: {phone}% when paying with the phone, {small} on payments under {under}, 1 to 2% abroad, {other} in another currency. So a little more than the bill has to be on it then.', { phone: lang === 'de' ? '0,2' : '0.2', small: usd(30), under: usd(5000), other: usd(40) })}</Ask>
    </div>
  </div></section>
  <Start />
</>;
