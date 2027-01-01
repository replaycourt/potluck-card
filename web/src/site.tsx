// What stands around every page but the phone of a trip: the head with the menu, and the foot.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { choose, lang, page, t } from './i18n.ts';
import { MarkOnDark } from './card.tsx';
import sailsBlock from './pictures/sails-block.svg';
import sailsRow from './pictures/sails-row.svg';

const at = location.pathname.replace(/\/$/, '') || '/', here = (path: string) => (at === path ? 'page' as const : undefined);
/** A place on the start page: there it only scrolls. */
const place = (id: string) => (at === '/' ? `#${id}` : `${page('/')}#${id}`);

/** This address in the other language. What else stands in it stays. */
const inOther = () => { const q = new URLSearchParams(location.search); q.set('lang', lang === 'de' ? 'en' : 'de'); return `?${q}${location.hash}`; };
/** Reloads the page in the other language; it stays that way on this device. */
export const Switch = () => <a class="lang" onClick={() => choose(lang === 'de' ? 'en' : 'de')} href={inOther()} hreflang={lang === 'de' ? 'en' : 'de'} lang={lang === 'de' ? 'en' : 'de'}>{lang === 'de' ? 'English' : 'Deutsch'}</a>;

const Brand = () => <a href={page('/')} class="brand"><MarkOnDark />Potluck Card</a>;

function Head() {
  const [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); button.current?.focus(); } };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [open]);
  return <header class="site-header"><div class="wrap">
    <Brand />
    <p class="demo-badge">{t('Demo with test money')}</p>
    <button ref={button} class="menu-button" type="button" aria-expanded={open} aria-controls="menu" aria-label={t('Menu')} onClick={() => setOpen(!open)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8h18M3 16h18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /></svg></button>
    <nav class={`menu ${open ? 'open' : ''}`} id="menu" aria-label={t('Main menu')} onClick={(e) => { if ((e.target as Element).closest('a')) setOpen(false); }}>
      <a href={page('/how')} aria-current={here('/how')}>{t('How it works')}</a>
      <a href={place('costs')}>{t('Costs')}</a>
      <a href={place('questions')}>{t('Questions')}</a>
      <Switch />
      <a class="button" href={page('/new')} aria-current={here('/new')}>{t('Start a trip')}</a>
    </nav>
  </div></header>;
}

const Foot = () => <footer class="site-footer"><div class="wrap">
  <div class="row"><Brand /><nav aria-label={t('Foot of the page')}>
    <a href={page('/how')}>{t('How it works')}</a>
    <a href={page('/real')}>{t('What is real')}</a>
    <a href="/film/">{t('Film, 95 seconds')}</a>
    <a href="https://github.com/replaycourt/potluck-card">{t('Source code')}</a>
  </nav></div>
  <p>{t('Demo with test money: test cards, no real money. A project by replaycourt for the Vibed Hackathon.')}</p>
</div></footer>;

export const Shell = ({ children }: { children: ComponentChildren }) => <><Head /><main>{children}</main><Foot /></>;

/** A question that opens with a tap. */
export const Ask = ({ q, children }: { q: string; children: ComponentChildren }) => <details><summary>{q}</summary><p>{children}</p></details>;

/** The last thing on a page: one's own trip. One sail for each of the 24 families of the example. */
export const Start = () => <section class="start"><div class="wrap">
  <picture><source media="(max-width: 640px)" srcset={sailsBlock} /><img class="start-sails" src={sailsRow} alt="" /></picture>
  <h2>{t('And where are you going?')}</h2>
  <p class="lead">{t('Start a trip and try it out with test money.')}</p>
  <div class="buttons"><a class="button" href={page('/new')}>{t('Start a trip')}</a></div>
</div></section>;
