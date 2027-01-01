// One browser can be two people on the same trip: whoever tries it out with only one device opens it once more in a new tab.
// `family` in the address says that this tab is the other one. It has an entry of its own in what this browser keeps.
import { lang, page } from './i18n.ts';

export const second = new URLSearchParams(location.search).has('family');
/** Who is offered that: whoever goes along, and where everyone pays everybody. Not a real family, and not the second one once more. */
export const mayTry = (goes: boolean, everyone: boolean) => !second && (goes || everyone);
/** The same trip in this browser, as somebody else. */
export const secondSelf = (code: string) => `${page(`/t/${code}`)}&family`;
/** Under which name this browser keeps who it is on this trip. */
export const keptAs = (code: string) => `potluck:${code}${second ? ':family' : ''}`;
/** This address in the other language. What else stands in it stays. */
export const inOther = () => { const q = new URLSearchParams(location.search); q.set('lang', lang === 'de' ? 'en' : 'de'); return `?${q}${location.hash}`; };
