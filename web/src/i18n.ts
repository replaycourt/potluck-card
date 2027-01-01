// English is written in the code, German comes from de.ts. The page starts in English, whatever the
// browser speaks; the link at the top changes it for good, and a link that asks for a language does so for its own page.
import { COMPANIONS, TRIP, WORDS } from '../../src/core/example.ts';
import type { TripView } from '../../src/core/protocol.ts';
import { de } from './de.ts';

export type Lang = 'en' | 'de';
/** What somebody chose. A name of its own: under the old one, `potluck:lang`, German also stands where nobody chose it, from links that asked for it. */
const KEPT = 'potluck:language';
const pick = (): Lang => {
  const asked = new URLSearchParams(location.search).get('lang');
  try {
    const kept = asked ?? localStorage.getItem(KEPT);
    return kept === 'de' ? 'de' : 'en';
  } catch { return asked === 'de' ? 'de' : 'en'; }
};
export const lang: Lang = pick();
document.documentElement.lang = lang;
/** The other language, for good: the link at the top. */
export const choose = (to: Lang) => { try { localStorage.setItem(KEPT, to); } catch { /* then for this page */ } };
/** Another page of this one, in the language of this page: always said, so it also holds when the address is passed on. */
export const page = (path: string) => `${path}?lang=${lang}`;
/** The link to a trip. Who invites in German is read in German. */
export const link = (code: string) => `${location.origin}/t/${code}${lang === 'de' ? '?lang=de' : ''}`;

export function t(text: string, values: Record<string, string | number> = {}): string {
  const said = lang === 'de' && Object.hasOwn(de, text) ? de[text] : text;
  return said.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all));
}

/** The trip of the demo in the language of the page. Names that somebody typed stay as they are, on every other trip all of them. */
export const ours = (v: TripView): TripView => (v.demo ? { ...v, name: v.name === TRIP ? t(TRIP) : v.name, members: v.members.map((m) => (COMPANIONS.includes(m.name) ? { ...m, name: t(m.name) } : m)) } : v);
const SHOP_WORDS = WORDS.filter((w) => w !== TRIP && !COMPANIONS.includes(w));
/** What a payment was for: what the page suggests in the language of the page, what somebody typed as it is. */
export const said = (word: string) => (SHOP_WORDS.includes(word) ? t(word) : word);
/** The other way round: what goes to the server is the same in both languages. */
export const unsaid = (word: string) => SHOP_WORDS.find((w) => t(w) === word) ?? word;
/** After "by" and "for" German says "Herrn Klein". A name stays on one line. */
export const to = (name: string) => (lang === 'de' ? name.replace(/^Herr (?=\S)/, 'Herrn ') : name).replaceAll(' ', '\u00a0');
/** Whose: "Ms Weber’s", "Frau Webers", "Herrn Kleins", "Jonas’". */
export const of = (name: string) => to(name) + (lang === 'en' ? '’s' : /[sßxz]$/i.test(name) ? '’' : 's');
export const list = (names: string[]) => new Intl.ListFormat(lang === 'de' ? 'de-DE' : 'en-US').format(names);

const format = (dollars: number, digits: number) => {
  const n = dollars.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return lang === 'de' ? `${n}\u00A0$` : `$${n}`;
};
/** Exact, whole dollars without cents. */
export const usd = (cents: number) => format(cents / 100, cents % 100 ? 2 : 0);
/** Always with cents, and with a minus when it went out of the pot: where amounts stand below each other on the start page. */
export const exact = (cents: number) => `${cents < 0 ? '−' : ''}${format(Math.abs(cents) / 100, 2)}`;
/** As it stands in a list: with a minus when it went out of the pot. */
export const signed = (cents: number) => (cents < 0 ? `−${usd(-cents)}` : usd(cents));
/** As somebody would type it. */
export const plain = (cents: number) => (cents / 100).toFixed(cents % 100 ? 2 : 0).replace('.', lang === 'de' ? ',' : '.');

document.title = `Potluck Card: ${t('One pot for the class trip')}`;
