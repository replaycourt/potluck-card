// The public side on Cloudflare Pages: files from here, everything under /api from the worker behind it.
export default {
  fetch(request, env) {
    return new URL(request.url).pathname.startsWith('/api/') ? env.API.fetch(request) : env.ASSETS.fetch(request);
  },
};
