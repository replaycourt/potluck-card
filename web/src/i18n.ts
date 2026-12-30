// English is written in the code, German comes from de.ts. The page starts in English.
import { de } from './de.ts';

export type Lang = 'en' | 'de';
const pick = (): Lang => {
  const asked = new URLSearchParams(location.search).get('lang');
  try {
    if (asked === 'de' || asked === 'en') localStorage.setItem('potluck:lang', asked);
    return localStorage.getItem('potluck:lang') === 'de' ? 'de' : 'en';
  } catch { return asked === 'de' ? 'de' : 'en'; }
};
export const lang: Lang = pick();
document.documentElement.lang = lang;

/** Unknown texts, such as a shop name someone typed, stay as they are. */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const said = lang === 'de' ? de[text] ?? text : text;
  return said.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all));
}

const format = (dollars: number, digits: number) => {
  const n = dollars.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return lang === 'de' ? `${n} $` : `$${n}`;
};
export const money = (cents: number) => format(cents / 100, 2);
export const short = (cents: number) => format(cents / 100, cents % 100 ? 2 : 0);
/** For pictures, where the exact cent only gets in the way. */
export const whole = (cents: number) => format(Math.round(cents / 100), 0);
