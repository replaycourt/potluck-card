import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { default: front } = await import(new URL('../web/public/_worker.js', import.meta.url).href) as { default: { fetch(r: Request, env: unknown): Promise<Response> } };
const KEEP = { 'cache-control': 'public, max-age=31536000, immutable' }, page = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8', ...KEEP } });
const there: Record<string, () => Response> = { '/files/index-1.js': () => new Response('1', { headers: { 'content-type': 'application/javascript', ...KEEP } }), '/files/a.webp': () => new Response('2', { headers: { 'content-type': 'image/webp', ...KEEP } }) };
const env = { API: { fetch: (r: Request) => new Response(`api ${new URL(r.url).pathname}`) }, ASSETS: { fetch: (r: Request) => (there[new URL(r.url).pathname] ?? page)() } }; // what is not there: the start page, as Pages does it
const get = (path: string) => front.fetch(new Request(`https://potluck.test${path}`), env);

test('files, the pages of the app and the server behind it are passed on as they are', async () => {
  assert.equal(await (await get('/api/status')).text(), 'api /api/status');
  for (const [path, kept] of [['/files/index-1.js', '1'], ['/files/a.webp', '2']] as const) { const r = await get(path); assert.deepEqual([r.status, await r.text(), r.headers.get('cache-control')], [200, kept, KEEP['cache-control']]); }
  for (const path of ['/', '/new', '/t/ABCDEFGH']) { const r = await get(path); assert.deepEqual([r.status, r.headers.get('content-type')], [200, 'text/html; charset=utf-8']); }
});

test('a file that is not there is never kept, and never the start page', async () => {
  const picture = await get('/files/gone.webp'), style = await get('/files/gone.css'); for (const r of [picture, style]) assert.deepEqual([r.status, r.headers.get('cache-control')], [404, 'no-store']);
});

test('when the program itself is not there yet, the page loads once more, five times at most', async () => {
  const r = await get('/files/index-2.js'), code = await r.text(); assert.deepEqual([r.status, r.headers.get('cache-control'), r.headers.get('content-type')], [200, 'no-store', 'application/javascript']);
  const kept = new Map<string, string>(), waits: number[] = []; let loads = 0;
  const run = new Function('sessionStorage', 'setTimeout', 'location', code), store = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) };
  for (let i = 0; i < 9; i++) run(store, (f: () => void, ms: number) => { waits.push(ms); f(); }, { reload: () => loads++ });
  assert.equal(loads, 5); assert.deepEqual(waits, [800, 1600, 2400, 3200, 4000]);
  run({ getItem: () => { throw new Error('no storage'); } }, () => assert.fail('no endless loop'), {});
});

test('the folder of the files is the same for the build, for how long they are kept, and for the front door', () => {
  const read = (f: string) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  assert.match(read('vite.config.ts'), /assetsDir: 'files'/); assert.match(read('public/_headers'), /^\/files\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m); assert.match(read('public/_worker.js'), /startsWith\('\/files\/'\)/);
});

test('the page itself counts its tries like the front door, and takes the hint away before it draws', () => {
  const main = readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8'), door = readFileSync(new URL('../web/public/_worker.js', import.meta.url), 'utf8');
  for (const [source, n] of [[main, 'tries'], [door, 'n']] as const) for (const part of ["getItem('again')", "setItem('again', String(" + n + ' + 1))', n + ' < 5', '800 * (' + n + ' + 1)']) assert.ok(source.includes(part), part);
  assert.match(readFileSync(new URL('../web/src/style.css', import.meta.url), 'utf8'), /^:root \{\n {2}--ink: #/, 'what the page looks for to see whether its style sheet is there'); assert.ok(main.includes("getPropertyValue('--ink')"));
  assert.ok(main.indexOf('app.replaceChildren()') > 0 && main.indexOf('app.replaceChildren()') < main.indexOf('render(<>'));
});
