import { authenticate } from './auth/pat.ts';
import { mcp } from './mcp/index.ts';
import { invoke, expire } from './core/index.ts';
import { drain, type Hooks } from './events.ts';
import type { ModelEnv } from './models.ts';
import { read, Problem, type Row } from './db/index.ts';
import { page, scriptHash } from './ui/index.ts';
import { identity } from './auth/access.ts';
import { oauth } from './auth/oauth.ts';
export type Env = Hooks &
  ModelEnv & {
    LOCAL_USER?: string;
    LOCAL_PIN?: string;
    LOCAL_PIN_ENABLED?: string;
    UI_HOST?: string;
    MCP_HOST?: string;
    ACCESS_ISSUER?: string;
    UI_AUD?: string;
    AUTHORIZE_AUD?: string;
    OAUTH_KV?: KVNamespace;
    OAUTH_REDIRECTS?: string;
  };
const deny = (status = 401) => new Response('Unauthorized', { status });
async function route(req: Request, e: Env, ctx: ExecutionContext) {
  const u = new URL(req.url),
    path = u.pathname,
    origin = req.headers.get('Origin'),
    host = req.headers.get('host');
  if (host && host.toLowerCase() !== u.host) return deny(403);
  const local =
    e.LOCAL_PIN_ENABLED === 'true' &&
    !e.UI_HOST &&
    !e.MCP_HOST &&
    !!e.LOCAL_USER &&
    !!e.LOCAL_PIN &&
    ['localhost', '127.0.0.1'].includes(u.hostname);
  if (
    !local &&
    (!e.UI_HOST ||
      !e.MCP_HOST ||
      e.MCP_HOST === e.UI_HOST ||
      u.protocol !== 'https:' ||
      ![e.UI_HOST, e.MCP_HOST].includes(u.host))
  )
    return deny(403);
  const auth = req.headers.get('Authorization');
  if ((local && path === '/mcp') || u.host === e.MCP_HOST) {
    if (path === '/mcp') {
      if (origin && origin !== u.origin && origin !== 'https://chatgpt.com') return deny(403);
      if (local || /^Bearer +cl_pat_/i.test(auth ?? '')) {
        const a = await authenticate(e.DB, auth);
        return a ? mcp(req, e, ctx, a) : deny();
      }
    } else if (
      !['/oauth/authorize', '/oauth/token', '/oauth/register'].includes(path) &&
      !path.startsWith('/.well-known/')
    )
      return deny(404);
    return oauth(req, e, ctx);
  }
  if (origin && origin !== u.origin) return deny(403);
  if (auth) return deny();
  const owner = local ? e.LOCAL_USER : (await identity(req, e, e.UI_AUD))?.user_id;
  if (!owner) return deny();
  if ((path === '/' || path.startsWith('/ui/')) && req.method === 'GET') {
    const html = local
      ? page
      : page.replace('ローカル検証', 'Access').replace(/<form id="login">.*?<\/form>/s, '');
    return new Response(html, {
      headers: {
        'content-type': 'text/html;charset=utf-8',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${await scriptHash()}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`,
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    });
  }
  if (local && req.headers.get('X-Human-Pin') !== e.LOCAL_PIN) return deny();
  if (
    !local &&
    req.method === 'POST' &&
    (origin !== u.origin || req.headers.get('X-CueLoop-CSRF') !== '1')
  )
    return deny(403);
  if (u.pathname === '/api/human/inbox' && req.method === 'GET') {
    await expire(e.DB, owner);
    const health = await read(e.DB).one(
      `SELECT
      (SELECT max(last_pull_at) FROM agent_clients WHERE owner_user_id=? AND status='active') last_pull_at,
      (SELECT min(d.decided_at) FROM decisions d JOIN works w USING(work_id) WHERE actor_user_id=? AND d.validity='active' AND delivery_status='pending_pickup' AND d.effective_confirmed_state_version=w.confirmed_state_version) oldest,
      (SELECT count(*) FROM event_subscriptions s JOIN agent_clients a USING(owner_user_id,agent_id) WHERE s.owner_user_id=? AND s.status='active' AND a.status='active' AND s.refresh_before>?) active_subscriptions`,
      owner,
      owner,
      owner,
      Date.now(),
    );
    const items = await read(e.DB).all(
      "SELECT w.title,w.confirmed_state_version,w.external_ref,w.confirmed_state,c.cue_id,c.work_id,c.status,c.revision,r.body,r.created_at,d.delivery_status,d.decision_id,d.revision AS decision_revision,d.effective_confirmed_state_version,d.instruction,d.action_type,d.decided_at,d.selected_option_id,d.scope,e.status AS execution_status,e.ack_summary,COALESCE(json_extract(e.reconciliation,'$.evidence'),e.evidence) AS evidence,json_extract(e.reconciliation,'$.at') AS reconciled_at FROM cues c JOIN works w USING(work_id) JOIN cue_revisions r USING(cue_id,revision) LEFT JOIN (SELECT *,json_extract(body,'$.instruction') instruction,json_extract(body,'$.selected_option_id') selected_option_id FROM decisions WHERE validity='active') d ON d.decision_id=(SELECT decision_id FROM decisions WHERE cue_id=c.cue_id AND validity='active' ORDER BY rowid DESC LIMIT 1) LEFT JOIN executions e ON e.execution_id=d.active_execution_id WHERE w.owner_user_id=? ORDER BY r.created_at DESC",
      owner,
    );
    return Response.json({
      items,
      health: {
        last_pull_at: health!.last_pull_at,
        oldest_pending_ms: health!.oldest == null ? null : Math.max(0, Date.now() - health!.oldest),
        active_subscriptions: health!.active_subscriptions,
      },
    });
  }
  if (
    u.pathname === '/api/human/submit_decision' &&
    req.method === 'POST' &&
    req.headers.get('Origin') === u.origin &&
    req.headers.get('Content-Type')?.startsWith('application/json')
  ) {
    const r = await invoke(
      e.DB,
      { owner, agent: null, scopes: [] },
      'submit_decision',
      await req.json<Row>(),
      () => ctx.waitUntil(drain(e)),
    );
    return Response.json(r);
  }
  return new Response(null, { status: 404 });
}
export default {
  async fetch(req: Request, e: Env, ctx: ExecutionContext) {
    try {
      const r = await route(req, e, ctx);
      const h = new Headers(r.headers);
      h.set('Cache-Control', 'no-store');
      return new Response(r.body, { headers: h, status: r.status });
    } catch (err) {
      if (err instanceof Problem)
        return Response.json(
          { code: err.message, ...err.details },
          { status: err.message === 'FORBIDDEN' ? 403 : 409 },
        );
      return Response.json(
        { code: err instanceof SyntaxError ? 'BAD_JSON' : 'INTERNAL' },
        { status: err instanceof SyntaxError ? 400 : 500 },
      );
    }
  },
  async scheduled(_: ScheduledController, e: Env) {
    const users = await read(e.DB).all(
      "SELECT DISTINCT actor_user_id FROM decisions WHERE delivery_status='leased' AND lease_expires_at<=? LIMIT 25",
      Date.now(),
    );
    for (const user of users) await expire(e.DB, user.actor_user_id);
    await drain(e);
  },
};
