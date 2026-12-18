import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT, exportJWK } from 'jose';
import { createHash, randomBytes } from 'node:crypto';
import { runtime } from './support.ts';
import { read } from '../src/db/index.ts';
const ui = 'https://ui.example.test',
  mcp = 'https://mcp.example.test',
  issuer = 'https://fixture.cloudflareaccess.com',
  redirect = 'https://client.example.test/callback';
for (const withEvents of [false, true])
  test('Access, OAuth code + PKCE and PAT on two independent hosts, events=' + withEvents, async (t) => {
    const keys = await generateKeyPair('RS256');
    const cert = { ...(await exportJWK(keys.publicKey)), kid: 'test', alg: 'RS256' };
    const jwt = (aud = 'ui', sub = 'person', iss = issuer) =>
      new SignJWT({ type: 'app' })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setIssuer(iss)
        .setAudience(aud)
        .setSubject(sub)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(keys.privateKey);
    let challenged = 0,
      delivered = 0;
    const app = await runtime(
      {
        kvNamespaces: ['OAUTH_KV'],
        bindings: {
          HOOK_HOST: 'events.example.test',
          HOOK_KEY: randomBytes(32).toString('base64'),
          UI_HOST: new URL(ui).host,
          MCP_HOST: new URL(mcp).host,
          ACCESS_ISSUER: issuer,
          UI_AUD: 'ui',
          AUTHORIZE_AUD: 'auth',
          OAUTH_REDIRECTS: redirect,
          LOCAL_PIN_ENABLED: 'true',
          LOCAL_PIN: 'pin',
          LOCAL_USER: 'owner',
        },
        outboundService: async (req) => {
          if (req.url === 'https://events.example.test/fixture') {
            const b = await req.json();
            if (b.type === 'verification') {
              challenged++;
              return Response.json({ challenge: b.challenge });
            }
            delivered++;
            return new Response(null, { status: 204 });
          }
          assert.equal(req.url, issuer + '/cdn-cgi/access/certs');
          return Response.json({ keys: [cert] });
        },
      },
      'test/hosts.ts',
    );
    t.after(() => app.close());
    const db = app.db,
      { one } = read(db);
    await db
      .prepare(
        "INSERT INTO auth_identities VALUES('id','owner',?,'person','user@example.test','active')",
      )
      .bind(issuer)
      .run();
    const worker = await app.mf.getWorker();
    const get = (url, headers = {}, body = undefined, method = body ? 'POST' : 'GET') =>
      worker.fetch(url, {
        headers: { Host: new URL(url).host, ...headers },
        method,
        body,
        redirect: 'manual',
      });
    const access = (token) => ({ 'Cf-Access-Jwt-Assertion': token });
    const token = await jwt(),
      valid = access(token),
      auth = access(await jwt('auth'));
    const inbox = ui + '/api/human/inbox',
      api = mcp + '/mcp';
    const json = { 'Content-Type': 'application/json' },
      form = { 'Content-Type': 'application/x-www-form-urlencoded' };
    const call = async (bearer, name, args = {}) => {
      const r = await get(
        api,
        { ...json, Authorization: 'Bearer ' + bearer, Accept: 'application/json, text/event-stream' },
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      );
      assert.equal(r.status, 200, name + ' ' + r.status);
      const raw = await r.text();
      const reply = JSON.parse(raw.match(/^data: (.+)$/m)?.[1] ?? raw);
      return reply.result ?? reply;
    };
    await t.test('reject invalid Access and wrong paths / CSRF', async () => {
      assert.equal((await get(inbox, valid)).status, 200);
      for (const bad of [
        token.slice(0, -5) + 'AAAAA',
        await jwt('auth'),
        await jwt('ui', 'stranger'),
        await jwt('ui', 'person', 'https://other.example.test'),
      ])
        assert.equal((await get(inbox, access(bad))).status, 401);
      assert.equal((await get(ui + '/', { 'X-Human-Pin': 'pin' })).status, 401);
      assert.equal((await get('http://localhost/', valid)).status, 403);
      assert.equal((await get(ui + '/', { ...valid, 'X-Test-Host': 'bad.test' })).status, 403);
      assert.equal((await get('https://bad.test/', valid)).status, 403);
      assert.equal((await get(mcp + '/api/human/inbox', valid)).status, 404);
      assert.equal((await get(ui + '/mcp', { Authorization: 'Bearer ' + app.pats.alpha })).status, 401);
      assert.equal((await get(ui + '/ui/test', valid)).status, 200);
      assert.equal(
        (await get(ui + '/api/human/submit_decision', { ...valid, ...json, 'X-Test-Origin': ui }, '{}'))
          .status,
        403,
      );
      assert.equal(
        (
          await get(
            ui + '/api/human/submit_decision',
            { ...valid, ...json, 'X-Test-Origin': mcp, 'X-CueLoop-CSRF': '1' },
            '{}',
          )
        ).status,
        403,
      );
    });
    const challenge = await get(api);
    assert.equal(challenge.status, 401);
    assert.match(challenge.headers.get('WWW-Authenticate'), /resource_metadata/);
    const meta = await (await get(mcp + '/.well-known/oauth-authorization-server')).json();
    assert.equal(meta.authorization_endpoint, mcp + '/oauth/authorize');
    const reg = async (url) =>
      get(
        mcp + '/oauth/register',
        json,
        JSON.stringify({
          client_name: 'Local',
          redirect_uris: [url],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        }),
      );
    assert.equal((await reg('https://bad.test/cb')).status, 400);
    const client = await (await reg(redirect)).json();
    assert.ok(client.client_id, JSON.stringify(client));
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirect,
      scope: withEvents ? 'cueloop events offline_access' : 'cueloop offline_access',
      response_type: 'code',
      resource: api,
      state: 'xyz',
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    });
    const url = meta.authorization_endpoint + '?' + params;
    assert.equal((await get(url, valid)).status, 403);
    const consent = await get(url, auth);
    const html = await consent.text();
    assert.equal(consent.status, 200, html);
    assert.equal(html.includes('decision.created'), withEvents);
    assert.equal(consent.headers.get('Referrer-Policy'), 'strict-origin');
    const handle = html.match(/name="handle" value="([^"]+)"/)[1];
    const cookie = consent.headers.get('Set-Cookie').split(';')[0];
    const approval = new URLSearchParams({ handle, subject: 'id', decision: 'approve' }).toString();
    for (const origin of ['null', ui]) {
      const blocked = await get(
        meta.authorization_endpoint,
        { ...form, ...auth, 'X-Test-Origin': origin, Cookie: cookie },
        approval,
      );
      assert.equal(blocked.status, 403);
    }
    assert.equal(
      (await get(meta.authorization_endpoint, { ...form, ...auth, 'X-Test-Origin': mcp }, approval))
        .status,
      400,
    );
    const result = await get(
      meta.authorization_endpoint,
      { ...form, ...auth, 'X-Test-Origin': mcp, Cookie: cookie },
      approval,
    );
    assert.equal(result.status, 303, await result.text());
    const loc = new URL(result.headers.get('location'));
    assert.equal(loc.searchParams.get('state'), 'xyz');
    const exchange = (body) =>
      get(
        meta.token_endpoint,
        form,
        new URLSearchParams({ client_id: client.client_id, resource: api, ...body }).toString(),
      );
    const request = {
      grant_type: 'authorization_code',
      code: loc.searchParams.get('code'),
      code_verifier: verifier,
      redirect_uri: redirect,
    };
    const tokens = await (await exchange(request)).json();
    assert.ok(tokens.access_token, tokens.error_description);
    const pat = app.pats.alpha,
      oauth = tokens.access_token;
    const tool = async (name, args) => {
      const r = await call(oauth, name, { ...args, idempotency_key: crypto.randomUUID() });
      assert.equal(r.isError, false, JSON.stringify(r));
      return r.structuredContent;
    };
    const w = await tool('ensure_work', { title: '架空', dedup_key: 'one' });
    assert.equal(
      (await call(pat, 'get_work_context', { work_id: w.work_id })).structuredContent.work.work_id,
      w.work_id,
    );
    assert.equal(
      (await call(app.pats.foreign, 'get_work_context', { work_id: w.work_id })).structuredContent.code,
      'FORBIDDEN',
    );
    const eventRpc = async (method, params = {}, bearer = oauth) =>
      (
        await get(
          api,
          { ...json, Authorization: 'Bearer ' + bearer, Accept: 'application/json, text/event-stream' },
          JSON.stringify({ jsonrpc: '2.0', id: 5, method, params }),
        )
      ).json();
    assert.equal(!!(await eventRpc('server/discover')).result.capabilities.events, withEvents);
    assert.equal(!!(await eventRpc('events/list')).result, withEvents);
    const subscribe = (url, work_id = w.work_id) =>
      eventRpc('events/subscribe', {
        name: 'decision.created',
        arguments: { work_id },
        delivery: { mode: 'webhook', url, secret: 'whsec_' + randomBytes(32).toString('base64') },
      });
    for (const bad of [
      'https://127.0.0.1/',
      'https://events.example.test.attacker.test/',
      'https://events.example.test:443/',
      'https://events.example.test@localhost/',
      'http://events.example.test/',
      'https://events.example.test/#frag',
    ])
      assert.ok((await subscribe(bad)).error);
    const endpoint = 'https://events.example.test/fixture';
    assert.ok((await subscribe(endpoint, 'wrong-work')).error);
    assert.equal(challenged, 0);
    const subscribed = await subscribe(endpoint);
    assert.equal(!!subscribed.result, withEvents, JSON.stringify(subscribed));
    assert.equal(challenged, Number(withEvents));
    const c = await tool('create_cue', {
      ...w,
      question: '進めますか',
      facts: [
        {
          fact_type: 'quote',
          quote_or_fact: '内容確認',
          source_id_or_url: 'mail',
          source_label: '架空',
          observed_at: '2026-01-01T00:00:00Z',
        },
      ],
      will_change: ['案'],
      will_not_touch: ['送信'],
      allowed_operations: [],
      forbidden_operations: ['send'],
    });
    const answer = await get(
      ui + '/api/human/submit_decision',
      { ...json, ...valid, 'X-Test-Origin': ui, 'X-CueLoop-CSRF': '1' },
      JSON.stringify({ ...c, ...w, action_type: 'proceed', idempotency_key: crypto.randomUUID() }),
    );
    assert.equal(answer.status, 200);
    const { decision_id } = await answer.json();
    if (withEvents) {
      for (let i = 0; i < 50; i++) {
        if ((await one('SELECT status FROM event_outbox'))?.status === 'sent') break;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      assert.equal((await one('SELECT status FROM event_outbox'))?.status, 'sent');
      assert.equal(delivered, 1);
      const kv = await app.mf.getKVNamespace('OAUTH_KV');
      const key = 'grant:owner:' + oauth.split(':')[1];
      const grant = await kv.get(key);
      await kv.delete(key);
      await db.prepare("UPDATE event_outbox SET status='pending',next_attempt_at=0").run();
      await worker.scheduled({ cron: '*/5 * * * *' });
      assert.equal((await one('SELECT status FROM event_outbox')).status, 'pending');
      assert.equal(delivered, 1);
      await kv.put(key, JSON.stringify({ ...JSON.parse(grant), scope: ['cueloop'] }));
      await db.prepare('UPDATE event_outbox SET next_attempt_at=0').run();
      await worker.scheduled({ cron: '*/5 * * * *' });
      assert.equal((await one('SELECT status FROM event_outbox')).status, 'skipped');
      assert.equal(delivered, 1);
      await kv.put(key, grant);
    }
    assert.equal((await call(oauth, 'list_pending_decisions')).structuredContent.pending.length, 1);
    const h = (await (await get(inbox, valid)).json()).health;
    assert.ok(
      h.last_pull_at && h.oldest_pending_ms !== null && h.active_subscriptions === Number(withEvents),
    );
    const a = await tool('ack_decision', {
      decision_id,
      confirmed_state_version: 0,
      ack_summary: '送信しない',
    });
    assert.equal(
      (
        await tool('report_execution', {
          decision_id,
          execution_id: a.execution_id,
          status: 'unapplied',
          evidence: {
            note: '検証のみ',
            untouched_verified: ['原本'],
            applied_changes: [],
            artifact_refs: [],
          },
        })
      ).delivery_status,
      'completed',
    );
    await db
      .prepare(
        "UPDATE decisions SET delivery_status='leased',lease_expires_at=0,active_execution_id=? WHERE decision_id=?",
      )
      .bind(a.execution_id, decision_id)
      .run();
    await db
      .prepare("UPDATE executions SET status='leased' WHERE execution_id=?")
      .bind(a.execution_id)
      .run();
    await worker.scheduled({ cron: '*/5 * * * *' });
    assert.equal(
      (await one('SELECT delivery_status FROM decisions WHERE decision_id=?', decision_id))
        .delivery_status,
      'needs_reconciliation',
    );
    const refreshed = await (
      await exchange({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token })
    ).json();
    assert.ok(refreshed.access_token);
    assert.equal(!!(await eventRpc('events/list', {}, refreshed.access_token)).result, withEvents);
    await db
      .prepare("UPDATE agent_clients SET scopes='[\"get_work_context\"]' WHERE auth_type='oauth'")
      .run();
    assert.ok(
      (
        await call(refreshed.access_token, 'ensure_work', {
          title: 'blocked',
          dedup_key: 'never',
          idempotency_key: 'blocked',
        })
      ).error,
    );
    assert.equal(await one("SELECT * FROM works WHERE dedup_key='never'"), null);
    await db.prepare("UPDATE auth_identities SET status='disabled'").run();
    assert.equal((await get(api, { Authorization: 'Bearer ' + oauth })).status, 403);
    assert.equal((await get(inbox, valid)).status, 401);
    assert.ok(!(await exchange(request)).ok);
  });
