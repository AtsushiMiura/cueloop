import worker from '../src/index.ts';
// Miniflare's Node bridge rewrites Host to its ephemeral port.
export default {
  ...worker,
  fetch(request, env, ctx) {
    const incoming = new Request(request);
    incoming.headers.set('Host', request.headers.get('X-Test-Host') || new URL(request.url).host);
    if (request.headers.has('X-Test-Origin'))
      incoming.headers.set('Origin', request.headers.get('X-Test-Origin'));
    return worker.fetch(incoming, env, ctx);
  },
};
