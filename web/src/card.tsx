// The payment card as it looks everywhere: a painted evening at the sea, with the bus of the class. It comes in
// three looks (full colour, empty, frozen), which follow from one class.
import type { ComponentChildren, Ref } from 'preact';
import { t } from './i18n.ts';
import frost from './frost.svg';
import empty from './pictures/card-empty.webp';
import frozen from './pictures/card-frozen.webp';
import loaded from './pictures/card-loaded.webp';

/** The sign of the page, in its head and on the card. */
export const Mark = () => <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 4v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V4" fill="#fff" /><path d="M5 14h22v9a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5z" fill="#86B86B" /><path d="M5 4v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V4" fill="none" stroke="#10302B" stroke-width="3" stroke-linecap="round" /></svg>;

/** The same on the dark green of the head and the foot. */
export const MarkOnDark = () => <svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 14h22v9a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5z" fill="#86B86B" /><path d="M5 4v19a5 5 0 0 0 5 5h12a5 5 0 0 0 5-5V4" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" /></svg>;

/** Drawings that all cards share. Stands once on every page. */
export const CardParts = () => <svg width="0" height="0" style="position:absolute" aria-hidden="true">
    <defs><linearGradient id="pc-gold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F8E8B6"/><stop offset=".32" stop-color="#DDBB62"/><stop offset=".55" stop-color="#F3DD9C"/><stop offset=".8" stop-color="#C49A3C"/><stop offset="1" stop-color="#E7C878"/></linearGradient><linearGradient id="pc-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><mask id="pc-down" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#pc-fade)"/></mask></defs>
    <symbol id="pc-chip" viewBox="0 0 120 101"><rect x=".5" y=".5" width="119" height="100" rx="15" fill="url(#pc-gold)" stroke="#8F6C22" stroke-opacity=".7"/><g fill="none" stroke-width="2.6"><g stroke="#fff" stroke-opacity=".6" transform="translate(1.3 1.5)"><path id="pc-lines" d="M0 34H36M0 67H36M84 34H120M84 67H120M36 0V22Q36 34 36 34V67Q36 79 36 101M84 0V34V67V101M36 34Q36 26 44 26H76Q84 26 84 34M36 67Q36 75 44 75H76Q84 75 84 67"/></g><use href="#pc-lines" stroke="#7D5D1B" stroke-opacity=".85"/></g></symbol>
    <symbol id="pc-waves" viewBox="0 0 43 50"><g fill="none" stroke="currentColor" stroke-width="4.4" stroke-linecap="round"><path d="M5 18.5Q9 25 5 31.5M14 13Q21.500 25 14 37M23 7.500Q34 25 23 42.500M32 2.500Q46.500 25 32 47.500"/></g></symbol>
    <symbol id="pc-empty" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.500" fill="none" stroke="currentColor" stroke-width="3"/></symbol>
    <symbol id="pc-loaded" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#10302B"/><path d="M6.800 12.500l3.600 3.600 7-7.600" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></symbol>
    <symbol id="pc-frozen" viewBox="0 0 24 24"><g fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round"><path id="pc-arm" d="M12 12V1.500M8.800 3.800L12 7l3.200-3.200"/><use href="#pc-arm" transform="rotate(60 12 12)"/><use href="#pc-arm" transform="rotate(120 12 12)"/><use href="#pc-arm" transform="rotate(180 12 12)"/><use href="#pc-arm" transform="rotate(240 12 12)"/><use href="#pc-arm" transform="rotate(300 12 12)"/></g></symbol>
</svg>;

export type CardLook = 'empty' | 'loaded' | 'frozen';
const ART: Record<CardLook, string> = { empty, loaded, frozen };
const Art = ({ look }: { look: CardLook }) => <img class={`pc-art v-${look}`} src={ART[look]} alt="" />;
const Sign = ({ of }: { of: string }) => <svg aria-hidden="true"><use href={`#pc-${of}`} /></svg>;

const Face = ({ look, holder, last4 }: { look: CardLook; holder: string; last4?: string }) => <div class="pc-face">
    <Art look="empty" /><Art look="loaded" />{look === 'frozen' && <><Art look={look} /><img class="pc-frost" src={frost} alt="" /></>}
    <p class="pc-brand"><Mark />Potluck Card</p>
    <p class="pc-test">{t('TEST CARD')} <Sign of="waves" /></p>
    <svg class="pc-chip" aria-hidden="true"><use href="#pc-chip" /></svg>
    <p class="pc-number" aria-hidden="true">•••• •••• •••• {last4 ?? '••••'}</p>
    <p class="pc-holder">{holder.toUpperCase()}</p>
    <i class="pc-light" />
  </div>;

/** The card without the slip that says what is on it: a picture on the start page. */
export const CardFace = ({ label, ...face }: { look: CardLook; holder: string; last4: string; /** Read out instead of the drawing. */ label: string }) => <div class={`pc is-${face.look} v-${face.look}`} role="img" aria-label={label}><Face {...face} /></div>;

export function Card({ look, amount, holder, last4, label, children, box }: { look: CardLook; amount: string; holder: string; last4?: string; /** Read out instead of the drawing. */ label: string; /** The word on the slip. */ children: ComponentChildren; box?: Ref<HTMLDivElement> }) {
  return <div ref={box} class={`pc is-${look} v-${look} ${amount.length > 7 ? 'is-long' : ''}`} role="img" aria-label={label}>
    <Face look={look} holder={holder} last4={last4} />
    <div class="pc-slip"><p class="pc-balance">{amount}</p><p class="pc-state"><Sign of={look} /><span>{children}</span></p></div>
  </div>;
}
