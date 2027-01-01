// The public side on Cloudflare Pages: files from here, everything under /api from the worker behind it.

/** Loads the page once more, a few times at most: by then this deployment has arrived everywhere. */
const AGAIN = "try { const n = Number(sessionStorage.getItem('again')) || 0; if (n < 5) { sessionStorage.setItem('again', String(n + 1)); setTimeout(() => location.reload(), 800 * (n + 1)); } } catch {}\n";

/** The part of a film that was asked for; the whole one when it is another film by now. iPhones and iPads play nothing without it, and Pages itself only gives whole files. */
async function part(request, answer) {
  const headers = new Headers(answer.headers); headers.set('accept-ranges', 'bytes');
  const known = request.headers.get('if-range'), etag = headers.get('etag'), same = !known || (known === etag && !etag.startsWith('W/')); // the question whether it is still the same film
  const asked = request.headers.get('range')?.match(/^bytes=(?:(\d+)-(\d*)|-(\d+))$/); if (!asked || request.method !== 'GET' || answer.status !== 200 || !same) return new Response(answer.body, { status: answer.status, headers });
  const all = await answer.arrayBuffer(), size = all.byteLength, from = asked[3] ? Math.max(0, size - Number(asked[3])) : Number(asked[1]), to = asked[2] ? Math.min(Number(asked[2]), size - 1) : size - 1;
  if (from > to) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
  headers.set('content-range', `bytes ${from}-${to}/${size}`); headers.set('content-length', String(to - from + 1));
  return new Response(new Uint8Array(all, from, to - from + 1), { status: 206, headers }); // a view, not a second copy of the film
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return env.API.fetch(request);
    const answer = await env.ASSETS.fetch(request);
    if (pathname.endsWith('.mp4') && answer.headers.get('content-type')?.startsWith('video/')) return part(request, answer);
    // For a file that is not there Pages answers with the start page, to be kept for a year like every file in /files, or for a week like those in /fonts.
    // While a new version is on its way that hits a real visitor, and the page would stay blank for them.
    const kept = pathname.startsWith('/files/') || pathname.startsWith('/fonts/');
    if (!kept || !answer.headers.get('content-type')?.startsWith('text/html')) return answer;
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    return pathname.endsWith('.js') ? new Response(AGAIN, { headers: { ...headers, 'content-type': 'application/javascript' } }) : new Response('Not here.', { status: 404, headers });
  },
};
