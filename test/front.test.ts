import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOORS } from '../web/src/lookup.ts';
import { existsSync, readFileSync } from 'node:fs';

const { default: front } = await import(new URL('../web/public/_worker.js', import.meta.url).href) as { default: { fetch(r: Request, env: unknown): Promise<Response> } };
const KEEP = { 'cache-control': 'public, max-age=31536000, immutable' }, page = () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html; charset=utf-8', ...KEEP } });
const there: Record<string, () => Response> = { '/film/f.mp4': () => new Response('0123456789', { headers: { 'content-type': 'video/mp4', etag: '"x"' } }), '/files/index-1.js': () => new Response('1', { headers: { 'content-type': 'application/javascript', ...KEEP } }), '/files/a.webp': () => new Response('2', { headers: { 'content-type': 'image/webp', ...KEEP } }) };
const env = { API: { fetch: (r: Request) => new Response(`api ${new URL(r.url).pathname}`) }, ASSETS: { fetch: (r: Request) => (there[new URL(r.url).pathname] ?? page)() } }; // what is not there: the start page, as Pages does it
const get = (path: string) => front.fetch(new Request(`https://potluck.test${path}`), env);

test('files, the pages of the app and the server behind it are passed on as they are', async () => {
  assert.equal(await (await get('/api/status')).text(), 'api /api/status');
  for (const [path, kept] of [['/files/index-1.js', '1'], ['/files/a.webp', '2']] as const) { const r = await get(path); assert.deepEqual([r.status, await r.text(), r.headers.get('cache-control')], [200, kept, KEEP['cache-control']]); }
  for (const path of ['/', '/how', '/real', '/new', '/t/ABCDEFGH']) { const r = await get(path); assert.deepEqual([r.status, r.headers.get('content-type')], [200, 'text/html; charset=utf-8']); }
});

test('a file that is not there is never kept, and never the start page', async () => {
  for (const path of ['/files/gone.webp', '/files/gone.css', '/fonts/gone.woff2']) { const r = await get(path); assert.deepEqual([r.status, r.headers.get('cache-control')], [404, 'no-store']); }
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
  assert.match(read('vite.config.ts'), /assetsDir: 'files'/); assert.match(read('public/_headers'), /^\/files\/\*\n {2}Cache-Control: public, max-age=31536000, immutable$/m); assert.match(read('public/_worker.js'), /startsWith\('\/files\/'\) \|\| pathname\.startsWith\('\/fonts\/'\)/);
  assert.match(read('public/_headers'), /^\/fonts\/\*$/m); for (const page of ['src/site.css', 'public/film/index.html']) for (const [, font] of read(page).matchAll(/url\((\/fonts\/[^)]+)\)/g)) { assert.ok(existsSync(new URL(`../web/public${font}`, import.meta.url)), font); assert.ok(read('index.html').includes(`href="${font}" as="font"`), `${font} is fetched first`); }
});

test('the page itself counts its tries like the front door, and takes the hint away before it draws', () => {
  const main = readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8'), door = readFileSync(new URL('../web/public/_worker.js', import.meta.url), 'utf8');
  for (const [source, n] of [[main, 'tries'], [door, 'n']] as const) for (const part of ["getItem('again')", "setItem('again', String(" + n + ' + 1))', n + ' < 5', '800 * (' + n + ' + 1)']) assert.ok(source.includes(part), part);
  assert.match(readFileSync(new URL('../web/src/style.css', import.meta.url), 'utf8'), /^:root \{\n {2}--ink: #/, 'what the page looks for to see whether its style sheet is there'); assert.ok(main.includes("getPropertyValue('--ink')"));
  assert.ok(main.indexOf('app.replaceChildren()') > 0 && main.indexOf('app.replaceChildren()') < main.indexOf('render(<>'));
});

test('a film is given in the parts an iPhone asks for', async () => {
  const film = async (range?: string) => { const r = await front.fetch(new Request('https://potluck.test/film/f.mp4', range ? { headers: { range } } : {}), env); return [r.status, await r.text(), r.headers.get('content-range'), r.headers.get('accept-ranges')]; };
  assert.deepEqual(await film(), [200, '0123456789', null, 'bytes']);
  assert.deepEqual(await film('bytes=0-1'), [206, '01', 'bytes 0-1/10', 'bytes']);
  assert.deepEqual(await film('bytes=4-'), [206, '456789', 'bytes 4-9/10', 'bytes']);
  assert.deepEqual(await film('bytes=8-99'), [206, '89', 'bytes 8-9/10', 'bytes']);
  assert.deepEqual(await film('bytes=-3'), [206, '789', 'bytes 7-9/10', 'bytes']);
  assert.deepEqual((await film('bytes=10-')).slice(0, 3), [416, '', 'bytes */10']);
  const head = await front.fetch(new Request('https://potluck.test/film/f.mp4', { method: 'HEAD', headers: { range: 'bytes=0-1' } }), env); assert.deepEqual([head.status, head.headers.get('content-range')], [200, null]);
  assert.equal((await front.fetch(new Request('https://potluck.test/film/f.mp4', { headers: { range: 'bytes=4-', 'if-range': '"old"' } }), env)).status, 200, 'never parts of two films in one');
  assert.equal((await front.fetch(new Request('https://potluck.test/film/f.mp4', { headers: { range: 'bytes=4-', 'if-range': '"x"' } }), env)).status, 206, 'jumping within the same film stays in parts');
  for (const odd of ['bytes=-', 'bytes=a-b', 'bytes=0-1,4-5']) assert.deepEqual((await film(odd)).slice(0, 2), [200, '0123456789'], odd);
});

test('nobody who has begun to use the page loses what they have typed to a new try', () => {
  const main = readFileSync(new URL('../web/src/main.tsx', import.meta.url), 'utf8');
  assert.match(main, /for \(const e of \['input', 'click'\]\) addEventListener\(e, \(\) => \{ busy = true; \}/); assert.match(main, /if \(!busy\) location\.reload\(\)/);
});

test('the browser may ask exactly the entries to the public ledger that it asks, and nobody else', () => {
  const allowed = readFileSync(new URL('../web/public/_headers', import.meta.url), 'utf8').match(/connect-src ([^;]+);/)![1].split(' '); assert.deepEqual(allowed, ["'self'", ...DOORS.map((d) => new URL(d).origin)]); assert.ok(DOORS.every((d) => /devnet/.test(d)), 'the test network, and never the real one');
});
