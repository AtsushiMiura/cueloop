// Only bundled into the integration fixture. Production has no implicit input sharing.
import app from '../src/index.ts';
export default {
  fetch(req, env, ctx) {
    return app.fetch(
      req,
      {
        ...env,
        PROJECT: 'fixture',
        MASK: () => 'masked only',
        AI: {
          run: async (model, payload, { signal }) => {
            const r = await env.MODEL.fetch('https://model.example.org/', {
              method: 'POST',
              body: JSON.stringify({ model, ...payload }),
              signal,
            });
            return r.json();
          },
        },
        GCP: env.MODEL,
      },
      ctx,
    );
  },
};
