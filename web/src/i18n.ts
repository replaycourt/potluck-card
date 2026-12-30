// English is written in the code, German comes from de.ts. The page starts in English, and in
// German where the browser is German; the link at the top changes it for good.
import { de } from './de.ts';

export type Lang = 'en' | 'de';
const pick = (): Lang => {
  const asked = new URLSearchParams(location.search).get('lang');
  try {
    if (asked === 'de' || asked === 'en') localStorage.setItem('potluck:lang', asked);
    const kept = asked ?? localStorage.getItem('potluck:lang');
    if (kept) return kept === 'de' ? 'de' : 'en';
  } catch { if (asked) return asked === 'de' ? 'de' : 'en'; }
  return /^de\b/i.test(navigator.language) ? 'de' : 'en';
};
export const lang: Lang = pick();
document.documentElement.lang = lang;

/** Unknown texts, such as a shop name someone typed, stay as they are. */
export function t(text: string, values: Record<string, string | number> = {}): string {
  const said = lang === 'de' && Object.hasOwn(de, text) ? de[text] : text;
  return said.replace(/\{(\w+)\}/g, (all, name) => (name in values ? String(values[name]) : all));
}

const format = (dollars: number, digits: number) => {
  const n = dollars.toLocaleString(lang === 'de' ? 'de-DE' : 'en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return lang === 'de' ? `${n}\u00A0$` : `$${n}`;
};
export const money = (cents: number) => format(cents / 100, 2);
export const short = (cents: number) => format(cents / 100, cents % 100 ? 2 : 0);
/** For pictures, where the exact cent only gets in the way. */
export const whole = (cents: number) => format(Math.round(cents / 100), 0);

document.title = `Potluck Card: ${t('One card for the whole trip.')}`;
