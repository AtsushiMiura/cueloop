import { z } from 'zod';
import {
  bytes,
  json,
  hash,
  canonical,
  id,
  requireThat as check,
  read,
  type Actor,
  type Row,
} from './db/index.ts';
export type Hooks = {
  DB: D1Database;
  HOOK_KEY?: string;
  OAUTH_KV?: KVNamespace;
  ACCESS_ISSUER?: string;
  MCP_HOST?: string;
  HOOK_HOST?: string;
  HOOK_MAX_TTL_MS?: string;
  HOOK_TRANSPORT?: { fetch: (req: Request) => Promise<Response> };
};
const name = 'decision.created';
const text = { type: 'string' },
  args = z.strictObject({ work_id: z.string().min(1).optional() });
const sub = z.object({
  name: z.literal(name),
  arguments: args.default({}),
  delivery: z.object({
    mode: z.literal('webhook'),
    url: z.string().max(4096),
    secret: z
      .string()
      .max(94)
      .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/),
  }),
  ttlMs: z.int().positive().optional(),
  cursor: z.null().optional(),
});
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const decode = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function crypt(env: Hooks, value: string, encrypt: boolean, aad: string) {
  const key = await crypto.subtle.importKey('raw', decode(env.HOOK_KEY!), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  const iv = encrypt ? crypto.getRandomValues(new Uint8Array(12)) : decode(value.split('.')[0]);
  const alg = { name: 'AES-GCM', iv, additionalData: bytes(aad) };
  return encrypt
    ? b64(iv) + '.' + b64(await crypto.subtle.encrypt(alg, key, bytes(value)))
    : new TextDecoder().decode(await crypto.subtle.decrypt(alg, key, decode(value.split('.')[1])));
}
function destination(env: Hooks, url: string) {
  const u = new URL(url);
  check(
    url.startsWith('https://' + u.hostname + '/') && !/[\\#\s\u0000-\u001f]/.test(url),
    'UNSAFE_CALLBACK',
  );
  check(
    u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.port &&
      u.hostname === env.HOOK_HOST &&
      /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(u.hostname) &&
      !/(^|\.)(localhost|local|internal|lan|home|onion)$/.test(u.hostname),
    'UNSAFE_CALLBACK',
  );
  return u.href;
}
// A local receiver is injected only in tests. Production Workers global fetch enforces
// private/reserved IP blocks at connection time, preserving the pinned TLS hostname.
function transport(env: Hooks, req: Request) {
  if (env.HOOK_TRANSPORT) return env.HOOK_TRANSPORT.fetch(req);
  check(env.MCP_HOST && env.HOOK_HOST && new URL(req.url).hostname === env.HOOK_HOST, 'UNAVAILABLE');
  return fetch(req);
}
async function send(
  env: Hooks,
  url: string,
  sid: string,
  secrets: string[],
  event: string,
  body: string,
  guard?: () => Promise<boolean>,
) {
  const ts = String(Math.floor(Date.now() / 1000)),
    sigs = [];
  for (const s of secrets) {
    const raw = decode(s.slice(6));
    check(raw.length >= 24 && raw.length <= 64, 'INVALID_SECRET');
    const k = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, [
      'sign',
    ]);
    sigs.push('v1,' + b64(await crypto.subtle.sign('HMAC', k, bytes(event + '.' + ts + '.' + body))));
  }
  if (guard) check(await guard(), 'STALE_DELIVERY');
  return transport(
    env,
    new Request(destination(env, url), {
      method: 'POST',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'content-type': 'application/json',
        'webhook-id': event,
        'webhook-timestamp': ts,
        'webhook-signature': sigs.join(' '),
        'X-MCP-Subscription-Id': sid,
      },
    }),
  );
}
export async function events(env: Hooks, a: Actor, method: string, p: Row) {
  check(a.scopes.includes('events') && a.scopes.includes('list_pending_decisions'), 'FORBIDDEN');
  const db = env.DB,
    { one } = read(db);
  if (method === 'events/list')
    return {
      events: [
        {
          name,
          description: 'An actionable decision is available for pickup.',
          delivery: ['webhook'],
          inputSchema: z.toJSONSchema(args),
          payloadSchema: {
            type: 'object',
            properties: { decision_id: text, work_id: text },
            required: ['work_id', 'decision_id'],
            additionalProperties: false,
          },
        },
      ],
    };
  if (method === 'events/unsubscribe') {
    await db
      .prepare(
        "UPDATE event_subscriptions SET status='stopped',key_version=key_version+1 WHERE subscription_id=? AND agent_id=? AND owner_user_id=? AND credential_id=?",
      )
      .bind(z.string().parse(p.id ?? p.subscriptionId), a.agent, a.owner, a.credential ?? null)
      .run();
    return {};
  }
  check(method === 'events/subscribe' && env.HOOK_KEY && a.credential, 'UNAVAILABLE');
  const x = sub.parse(p);
  // Quarantine bootstrap. Never trust, log, or send to a client-supplied host automatically.
  if (!env.HOOK_HOST && a.identity) {
    const u = new URL(x.delivery.url);
    if (u.protocol === 'https:' && /^[a-z0-9.-]{1,253}$/.test(u.hostname))
      await db
        .prepare(
          'INSERT OR REPLACE INTO event_host_observation(agent_id,hostname,observed_at) VALUES(?,?,?)',
        )
        .bind(a.agent, u.hostname, Date.now())
        .run();
  }
  const url = destination(env, x.delivery.url),
    secret = x.delivery.secret,
    now = Date.now();
  if (x.arguments.work_id)
    check(
      await one('SELECT 1 FROM works WHERE work_id=? AND owner_user_id=?', x.arguments.work_id, a.owner),
      'FORBIDDEN',
    );
  const maxTtl = Number(env.HOOK_MAX_TTL_MS ?? 86400000);
  check(Number.isSafeInteger(maxTtl) && maxTtl > 0, 'UNAVAILABLE');
  const sid = await hash(canonical([a.owner, a.agent, url, name, x.arguments])),
    expires = now + Math.min(x.ttlMs ?? 3600000, maxTtl, 86400000);
  const old = await one('SELECT * FROM event_subscriptions WHERE subscription_id=?', sid);
  const continuing =
    old?.status === 'active' &&
    old.refresh_before > now &&
    old.credential_id === a.credential &&
    old.identity_id === (a.identity ?? null);
  const generation = continuing ? old!.generation : id();
  const aad = sid + ':' + generation;
  const previous = continuing ? await crypt(env, old!.signing_secret_enc, false, aad) : null;
  const verify = !old || previous !== secret || old.verified_at < now - 300000;
  if (verify) {
    const challenge = id();
    const res = await send(env, url, sid, [secret], id(), json({ type: 'verification', challenge }));
    check(res.ok && !res.redirected, 'CHALLENGE_FAILED');
    const echo = (await res.json<Row>()).challenge;
    check(
      typeof echo === 'string' &&
        crypto.subtle.timingSafeEqual(
          await crypto.subtle.digest('SHA-256', bytes(echo)),
          await crypto.subtle.digest('SHA-256', bytes(challenge)),
        ),
      'CHALLENGE_FAILED',
    );
  }
  check(Date.now() < expires, 'EXPIRED');
  const enc = await crypt(env, secret, true, aad);
  const endpoint = await crypt(env, url, true, aad + ':url');
  const result = await db
    .prepare(
      "INSERT INTO event_subscriptions(subscription_id,owner_user_id,agent_id,event_name,filters_json,callback_url,signing_secret_enc,next_signing_secret_enc,refresh_before,verified_at,status,credential_id,identity_id,generation) VALUES(?,?,?,?,?,?,?,?,?,?,'active',?,?,?) ON CONFLICT(subscription_id) DO UPDATE SET callback_url=excluded.callback_url,credential_id=excluded.credential_id,identity_id=excluded.identity_id,generation=excluded.generation,signing_secret_enc=excluded.signing_secret_enc,next_signing_secret_enc=excluded.next_signing_secret_enc,key_version=key_version+1,refresh_before=excluded.refresh_before,verified_at=excluded.verified_at,status='active' WHERE key_version=? AND status=?",
    )
    .bind(
      sid,
      a.owner,
      a.agent,
      name,
      canonical(x.arguments),
      endpoint,
      enc,
      previous && previous !== secret ? old!.signing_secret_enc : null,
      expires,
      verify ? now : old!.verified_at,
      a.credential,
      a.identity ?? null,
      generation,
      old?.key_version ?? 0,
      old?.status ?? '',
    )
    .run();
  check(result.meta.changes, 'SUBSCRIPTION_CHANGED');
  return { id: sid, refreshBefore: new Date(expires).toISOString(), cursor: null, truncated: false };
}
// workers-oauth-provider 1.4.2 uses grant:<user>:<id>. Absent or unknown
// grant formats fail closed. Access tokens may rotate during a subscription.
async function activeGrant(env: Hooks, s: Row) {
  if (!s.identity_id) return true;
  const g = await env.OAUTH_KV?.get<Row>('grant:' + s.owner_user_id + ':' + s.credential_id, 'json');
  // KV may be temporarily empty at another edge. Do not send while unresolved.
  check(g, 'GRANT_UNAVAILABLE');
  return (
    g.id === s.credential_id &&
    g.userId === s.owner_user_id &&
    g.metadata?.identity === s.identity_id &&
    g.metadata?.agent === s.agent_id &&
    g.resource === 'https://' + env.MCP_HOST + '/mcp' &&
    (!g.expiresAt || g.expiresAt * 1000 > Date.now()) &&
    Array.isArray(g.scope) &&
    g.scope.includes('events') &&
    (g.scope.includes('cueloop') || g.scope.includes('list_pending_decisions'))
  );
}
async function eligible(env: Hooks, r: Row) {
  const now = Date.now();
  return read(env.DB).one(
    `SELECT s.* FROM event_subscriptions s
 JOIN agent_clients c USING(agent_id,owner_user_id)
 JOIN decisions d ON d.actor_user_id=s.owner_user_id
 JOIN works w ON d.work_id=w.work_id AND w.owner_user_id=s.owner_user_id
 JOIN event_outbox o ON o.subscription_id=s.subscription_id AND o.generation=s.generation AND o.decision_id=d.decision_id
 WHERE o.event_id=? AND o.subscription_id=? AND o.attempt_count=? AND o.status='pending' AND o.next_attempt_at>?
 AND s.event_name=o.event_type AND s.event_name='decision.created'
 AND s.status='active' AND c.status='active' AND s.refresh_before>?
 AND ( (c.auth_type='oauth' AND EXISTS(SELECT 1 FROM auth_identities i WHERE i.user_id=s.owner_user_id AND i.identity_id=s.identity_id AND i.status='active' AND i.issuer=?))
 OR (c.auth_type='pat' AND s.identity_id IS NULL AND EXISTS(SELECT 1 FROM agent_tokens t WHERE t.agent_id=c.agent_id AND t.owner_user_id=c.owner_user_id AND t.token_id=s.credential_id AND t.status='active' AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>?))) )
 AND EXISTS(SELECT 1 FROM json_each(c.scopes) WHERE value='events')
 AND EXISTS(SELECT 1 FROM json_each(c.scopes) WHERE value='list_pending_decisions')
 AND d.validity='active' AND d.delivery_status='pending_pickup'
 AND d.effective_confirmed_state_version=w.confirmed_state_version
 AND coalesce(json_extract(s.filters_json,'$.work_id'),w.work_id)=w.work_id
 AND (d.target_agent_id IS NULL OR d.target_agent_id=s.agent_id)`,
    r.event_id,
    r.subscription_id,
    r.attempt_count + 1,
    now,
    now,
    env.ACCESS_ISSUER ?? null,
    now,
  );
}
export async function drain(env: Hooks) {
  const db = env.DB;
  for (const r of await read(db).all(
    "SELECT * FROM event_outbox WHERE status='pending' AND next_attempt_at<=? ORDER BY next_attempt_at LIMIT 5",
    Date.now(),
  )) {
    const key = [r.event_id, r.subscription_id],
      now = Date.now();
    const win = await db
      .prepare(
        "UPDATE event_outbox SET next_attempt_at=?, attempt_count=attempt_count+1 WHERE event_id=? AND subscription_id=? AND status='pending' AND next_attempt_at<=? AND attempt_count=?",
      )
      .bind(now + 30000, ...key, now, r.attempt_count)
      .run();
    if (!win.meta.changes) continue;
    const s = await eligible(env, r);
    let status = 'skipped',
      code = 0;
    if (s) {
      try {
        const aad = s.subscription_id + ':' + s.generation;
        const url = await crypt(env, s.callback_url, false, aad + ':url');
        const secrets = [await crypt(env, s.signing_secret_enc, false, aad)];
        if (s.next_signing_secret_enc && Date.now() - s.verified_at < 300000)
          secrets.push(await crypt(env, s.next_signing_secret_enc, false, aad));
        const resp = await send(
          env,
          url,
          s.subscription_id,
          secrets,
          r.event_id,
          r.payload_json,
          async () => {
            if (!(await activeGrant(env, s))) return false;
            const latest = await eligible(env, r);
            if (!latest) return false;
            check(latest.key_version === s.key_version, 'RENEWED');
            return true;
          },
        );
        code = resp.status;
        await resp.body?.cancel();
      } catch (error) {
        if (error instanceof Error && error.message === 'RENEWED') {
          // Preserve the fencing counter. A concurrent renewal needs a fresh signature.
          await db
            .prepare(
              "UPDATE event_outbox SET next_attempt_at=? WHERE event_id=? AND subscription_id=? AND attempt_count=? AND status='pending'",
            )
            .bind(Date.now(), ...key, r.attempt_count + 1)
            .run();
          continue;
        }
        if (error instanceof Error && error.message === 'STALE_DELIVERY') code = -1;
      }
      status =
        code === -1
          ? 'skipped'
          : code >= 200 && code < 300
            ? 'sent'
            : [410, 413].includes(code) || r.attempt_count >= 5
              ? 'failed'
              : 'pending';
    }
    const writes = [
      db
        .prepare(
          "UPDATE event_outbox SET status=?,last_http_status=?,next_attempt_at=? WHERE event_id=? AND subscription_id=? AND attempt_count=? AND status='pending'",
        )
        .bind(
          status,
          Math.max(0, code),
          Date.now() + 1000 * 2 ** r.attempt_count,
          ...key,
          r.attempt_count + 1,
        ),
    ];
    if (code === 410)
      writes.push(
        db
          .prepare(
            "UPDATE event_subscriptions SET status='stopped',key_version=key_version+1 WHERE subscription_id=? AND key_version=? AND EXISTS(SELECT 1 FROM event_outbox WHERE event_id=? AND subscription_id=? AND attempt_count=? AND last_http_status=410 AND status='failed')",
          )
          .bind(r.subscription_id, s!.key_version, ...key, r.attempt_count + 1),
      );
    await db.batch(writes);
  }
}
