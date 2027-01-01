// What the card is good for: the occasions, each with an example of how it would go. The class trip is the one the demo tells.
import { EACH, FAMILIES } from '../../src/core/example.ts';
import { t, usd } from './i18n.ts';

export const Uses = () => <section class="uses" id="uses"><div class="wrap">
  <h2>{t('What it is good for.')}</h2>
  <p class="lead">{t('Whenever many people pay for one thing, and nobody wants to lay out the money for all of them.')}</p>
  <ul>
    <li><h3>{t('Class trips')}</h3><p>{t('{n} families pay in {amount} each. Two teachers pay for accommodation, bus and museum from it.', { n: FAMILIES, amount: usd(EACH) })}</p></li>
    <li><h3>{t('Holidays with friends')}</h3><p>{t('Holiday home, shopping, boat trip: everybody pays in once, and nobody keeps a list of who owes whom.')}</p></li>
    <li><h3>{t('Clubs and teams')}</h3><p>{t('Going to an away game: whoever drives pays for petrol and dinner from the team’s pot, and everybody sees it.')}</p></li>
    <li><h3>{t('A present from everybody')}</h3><p>{t('Twelve people give something, one of them buys it, and what is left goes back to everybody.')}</p></li>
    <li><h3>{t('Parties and weddings')}</h3><p>{t('Hall, music and cake are paid by different people, all from the same pot.')}</p></li>
    <li><h3>{t('Outings and courses')}</h3><p>{t('Choir weekend, hiking group, course at the museum: who stays at home does not pay for the tickets.')}</p></li>
  </ul>
</div></section>;
