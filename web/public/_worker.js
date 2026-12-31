// The public side on Cloudflare Pages: files from here, everything under /api from the worker behind it.

/** Loads the page once more, a few times at most: by then this deployment has arrived everywhere. */
const AGAIN = "try { const n = Number(sessionStorage.getItem('again')) || 0; if (n < 5) { sessionStorage.setItem('again', String(n + 1)); setTimeout(() => location.reload(), 800 * (n + 1)); } } catch {}\n";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) return env.API.fetch(request);
    const answer = await env.ASSETS.fetch(request);
    // For a file that is not there Pages answers with the start page, to be kept for a year like every file in /files.
    // While a new version is on its way that hits a real visitor, and the page would stay blank for them.
    if (!pathname.startsWith('/files/') || !answer.headers.get('content-type')?.startsWith('text/html')) return answer;
    const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    return pathname.endsWith('.js') ? new Response(AGAIN, { headers: { ...headers, 'content-type': 'application/javascript' } }) : new Response('Not here.', { status: 404, headers });
  },
};
