import { test } from 'node:test';
import assert from 'node:assert/strict';

let n = 0;
/** The page opened in a German browser: `search` as in the address, `kept` what this device remembers. */
async function open(search: string, kept: Record<string, string> | null) {
  Object.assign(globalThis, { location: { search, origin: 'https://potluck.test', hash: '' }, document: { documentElement: {} }, localStorage: kept ? { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => { kept[k] = v; } } : { getItem() { throw new Error('private'); }, setItem() { throw new Error('private'); } } });
  Object.defineProperty(globalThis, 'navigator', { value: { language: 'de-DE' }, configurable: true });
  const { lang, link, choose, page } = await import(`../web/src/i18n.ts?${++n}`) as { lang: string; link: (code: string) => string; choose: (to: string) => void; page: (path: string) => string }; return { lang, link: link('ABCDEFGH'), choose, next: page('/new') };
}

test('the page starts in English, also in a German browser, and stays in the language somebody chose', async () => {
  assert.equal((await open('', {})).lang, 'en'); assert.equal((await open('', { 'potluck:lang': 'de' })).lang, 'en', 'what an old link left behind counts no more');
  const kept = {}, first = await open('', kept); first.choose('de'); assert.equal((await open('', kept)).lang, 'de'); assert.equal((await open('?lang=en', kept)).lang, 'en'); assert.equal((await open('', kept)).lang, 'de', 'a link asks for its own page only');
  (await open('', kept)).choose('en'); assert.equal((await open('?lang=de', kept)).lang, 'de'); assert.equal((await open('', kept)).lang, 'en', 'an invitation in German changes nothing for good'); (await open('', null)).choose('de');
  assert.equal((await open('?lang=fr', {})).lang, 'en'); assert.equal((await open('', null)).lang, 'en'); assert.equal((await open('?lang=de', null)).lang, 'de', 'also where nothing can be kept');
});

test('who invites in German is read in German', async () => {
  assert.equal((await open('', {})).link, 'https://potluck.test/t/ABCDEFGH'); assert.equal((await open('?lang=de', {})).link, 'https://potluck.test/t/ABCDEFGH?lang=de');
});

test('the next page opens in the language of this one', async () => {
  assert.equal((await open('', {})).next, '/new'); assert.equal((await open('?lang=de', {})).next, '/new?lang=de', 'a guest of a German invitation');
  assert.equal((await open('', { 'potluck:language': 'de' })).next, '/new'); assert.equal((await open('?lang=en', { 'potluck:language': 'de' })).next, '/new?lang=en', 'an English link for somebody who chose German');
  assert.equal((await open('?lang=de', null)).next, '/new?lang=de'); assert.equal((await open('?lang=en', { 'potluck:language': 'de' })).link, 'https://potluck.test/t/ABCDEFGH');
});
