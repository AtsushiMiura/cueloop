import {
  OAuthProvider,
  AuthorizationError,
  type OAuthHelpers,
  type OAuthResourceContext,
} from '@cloudflare/workers-oauth-provider';
import { identity } from './access.ts';
import { hash, read } from '../db/index.ts';
import { schemas } from '../core/guards.ts';
import type { Env } from '../index.ts';
import { mcp } from '../mcp/index.ts';

const tools = Object.keys(schemas);
const ceiling = [...tools, 'events'];
const supported = ['cueloop', ...ceiling, 'offline_access'];
const escape = (s: string) => s.replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
type Grant = { owner: string; agent: string; identity: string; client: string; tools: string[] };
type Bindings = Env & { OAUTH_KV: KVNamespace; OAUTH_PROVIDER: OAuthHelpers };
const denied = () => new Response('Forbidden', { status: 403 });
const permissions = (scope: string[]) =>
  ceiling.filter((t) => scope.includes(t) || (t !== 'events' && scope.includes('cueloop')));

async function consent(req: Request, e: Bindings) {
  const origin = 'https://' + e.MCP_HOST;
  if (new URL(req.url).pathname !== '/oauth/authorize') return new Response(null, { status: 404 });
  const user = await identity(req, e, e.AUTHORIZE_AUD);
  if (!user) return denied();
  const api = e.OAUTH_PROVIDER;
  if (req.method === 'GET') {
    const request = await api.parseAuthRequest(req);
    if (
      request.codeChallengeMethod !== 'S256' ||
      !request.codeChallenge ||
      request.responseType !== 'code' ||
      (request.resource && request.resource !== origin + '/mcp')
    )
      return denied();
    const details = await api.describeConsent(request);
    if (
      !e.OAUTH_REDIRECTS?.split(',').includes(request.redirectUri) ||
      details.redirectIsLoopback ||
      new URL(request.redirectUri).protocol !== 'https:'
    )
      return denied();
    const scopes = request.scope.length ? request.scope : ['cueloop'];
    if (
      scopes.some((s) => !supported.includes(s)) ||
      !permissions(scopes).length ||
      (scopes.includes('events') && !permissions(scopes).includes('list_pending_decisions'))
    )
      return denied();
    const { headers, handle } = await api.beginConsent(request);
    headers.set('Content-Type', 'text/html;charset=utf-8');
    headers.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    );
    // A no-referrer form navigation sends Origin: null. Keep the origin, omit OAuth query parameters.
    headers.set('Referrer-Policy', 'strict-origin');
    return new Response(
      `<!doctype html><html lang="ja"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CueLoop 接続確認</title><style>body{font:16px/1.7 system-ui;color:#183733;max-width:32rem;margin:8vh auto;padding:1.5rem;overflow-wrap:anywhere}button{padding:12px 20px;border:0;border-radius:9px;font-size:16px}button:first-of-type{background:#126253;color:white}</style>
<h1>CueLoop への接続</h1><p>${escape(user.email)} として <strong>${escape(details.clientName)}</strong> に接続を許可しますか？</p>
<p>アプリ名は自己申告です。接続先を確認してください。</p><strong>${escape(details.redirectHost)}</strong><p>許可する操作</p><p>${escape(permissions(scopes).join(' · '))}</p>${scopes.includes('events') ? '<p>decision.created の購読を許可し、回答時に案件IDと判断IDを通知します。</p>' : ''}<p>人間の回答確定は含みません。</p>
<form method="post" action="/oauth/authorize"><input type="hidden" name="handle" value="${escape(handle)}"><input type="hidden" name="subject" value="${escape(user.identity_id)}"><button name="decision" value="approve">許可する</button> <button name="decision" value="deny">拒否する</button></form></html>`,
      { headers },
    );
  }
  if (req.method !== 'POST' || req.headers.get('Origin') !== origin) return denied();
  const form = await req.formData(),
    handle = String(form.get('handle'));
  if (form.get('subject') !== user.identity_id) return denied();
  if (form.get('decision') !== 'approve') {
    const { headers } = await api.denyConsent(req, handle);
    return new Response(null, { status: 303, headers });
  }
  const approved = await api.approveConsent(req, handle);
  const request = approved.request,
    scope = request.scope.length ? request.scope : ['cueloop'];
  const agent = 'oauth_' + (await hash(JSON.stringify([user.user_id, request.clientId])));
  await e.DB.prepare(
    "INSERT INTO agent_clients(agent_id,owner_user_id,name,auth_type,scopes) VALUES(?,?,?,'oauth',?) ON CONFLICT(agent_id) DO NOTHING",
  )
    .bind(agent, user.user_id, 'OAuth', JSON.stringify(ceiling))
    .run();
  const registered = await read(e.DB).one(
    "SELECT scopes FROM agent_clients WHERE agent_id=? AND owner_user_id=? AND auth_type='oauth' AND status='active'",
    agent,
    user.user_id,
  );
  if (!registered) return denied();
  const registeredScopes: string[] = JSON.parse(registered.scopes);
  const props: Grant = {
    agent,
    owner: user.user_id,
    identity: user.identity_id,
    client: request.clientId,
    tools: permissions(scope).filter((t) => registeredScopes.includes(t)),
  };
  const { redirectTo } = await api.completeAuthorization({
    request,
    userId: user.user_id,
    scope,
    metadata: { agent, identity: user.identity_id },
    props,
  });
  approved.headers.set('Location', redirectTo);
  return new Response(null, { status: 303, headers: approved.headers });
}

// Cache configuration only. No request, credentials, env or grant is retained.
let cached: { origin: string; redirects?: string; provider: OAuthProvider<Bindings> } | undefined;
function configuredProvider(origin: string, redirects?: string) {
  if (cached?.origin === origin && cached.redirects === redirects) return cached.provider;
  const allowed = redirects?.split(',');
  const provider = new OAuthProvider<Bindings>({
    apiRoute: '/mcp',
    authorizeEndpoint: '/oauth/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    resourceMetadata: {
      resource: origin + '/mcp',
      authorization_servers: [origin],
      scopes_supported: ['cueloop', 'events'],
    },
    clientRegistrationCallback: ({ clientMetadata }) => {
      const urls = clientMetadata.redirect_uris;
      if (!Array.isArray(urls) || !urls.length || !urls.every((url) => allowed?.includes(url)))
        return { code: 'invalid_redirect_uri', description: 'Redirect not allowed' };
    },
    scopesSupported: supported,
    allowTokenExchangeGrant: false,
    clientIdMetadataDocumentEnabled: false,
    accessTokenTTL: 3600,
    refreshTokenTTL: 2592000,
    clientRegistrationTTL: 2592000,
    defaultHandler: { fetch: consent },
    apiHandler: {
      async fetch(r, env, context) {
        const { auth, props } = context as OAuthResourceContext<Grant>;
        if (
          !props ||
          auth.userId !== props.owner ||
          auth.clientId !== props.client ||
          auth.audience !== origin + '/mcp'
        )
          return denied();
        const row = await read(env.DB).one(
          "SELECT c.scopes FROM agent_clients c JOIN auth_identities i ON c.owner_user_id=i.user_id WHERE c.owner_user_id=? AND c.agent_id=? AND c.status='active' AND c.auth_type='oauth' AND i.identity_id=? AND i.status='active' AND i.issuer=?",
          props.owner,
          props.agent,
          props.identity,
          env.ACCESS_ISSUER,
        );
        if (!row) return denied();
        const permitted: string[] = JSON.parse(row.scopes);
        const scopes = permissions(auth.scope).filter(
          (t) => props.tools.includes(t) && permitted.includes(t),
        );
        if (!scopes.length) return denied();
        // Provider 1.4.2 authenticated token format. Persist only the grant ID, never the bearer.
        const [owner, grant, secret, ...rest] = auth.token.split(':');
        if (scopes.includes('events') && (owner !== props.owner || !grant || !secret || rest.length))
          return denied();
        return mcp(r, env, context, {
          owner: props.owner,
          agent: props.agent,
          scopes,
          credential: grant,
          identity: props.identity,
        });
      },
    },
  });
  cached = { origin, redirects, provider };
  return provider;
}

export async function oauth(req: Request, e: Env, ctx: ExecutionContext) {
  if (!e.OAUTH_KV) return new Response(null, { status: 503 });
  const origin = 'https://' + e.MCP_HOST;
  const provider = configuredProvider(origin, e.OAUTH_REDIRECTS);
  try {
    return await provider.fetch(req, { ...e } as Bindings, ctx);
  } catch (err) {
    if (err instanceof AuthorizationError)
      return new Response('Invalid or expired authorization request', { status: 400 });
    throw err;
  }
}
