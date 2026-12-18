import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { read } from '../src/db/index.ts';
import { runtime } from './support.ts';

test('stateless tool dispatch preserves protocol checks, strict arguments and per-request scopes', async (t) => {
  const app = await runtime();
  t.after(() => app.close());
  const { db, rpc, mf, pats } = app;
  const url = (await mf.ready).origin + '/mcp';
  const send = (extra, params, id = 'request-id') =>
    mf.dispatchFetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + pats.alpha,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...extra,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }),
    });
  const params = {
    name: 'ensure_work',
    arguments: { dedup_key: 'x', title: 'fixture', idempotency_key: 'once' },
  };
  for (const [headers, status] of [
    [{ Accept: 'application/json' }, 406],
    [{ 'Content-Type': 'text/plain' }, 415],
    [{ 'MCP-Protocol-Version': '1990-01-01' }, 400],
    [{ Origin: 'https://other.example.test' }, 403],
  ]) {
    const r = await send(headers, params);
    assert.equal(r.status, status, await r.text());
  }
  assert.equal(await read(db).one('SELECT * FROM works'), null);
  const strict = await rpc('tools/call', {
    name: 'list_active_works',
    arguments: JSON.parse('{"__proto__":42}'),
  });
  assert.equal(strict.result.structuredContent.code, 'INVALID_ARGUMENT');
  for (const name of ['ensure_work', 'create_cue']) {
    const bad = await rpc('tools/call', { name, arguments: { ...params.arguments, unexpected: true } });
    assert.equal(bad.result.isError, true);
    assert.equal(
      bad.result.structuredContent.code,
      name === 'create_cue' ? 'MISSING_EVIDENCE_OR_SCOPE' : 'INVALID_ARGUMENT',
    );
    assert.equal(bad.result.structuredContent.suggested_action, 'fill_required_fields');
  }
  assert.equal(await read(db).one('SELECT * FROM works'), null);
  const rev = '2026-07-28';
  const modern = {
    name: 'list_active_works',
    arguments: {},
    _meta: {
      'io.modelcontextprotocol/protocolVersion': rev,
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  };
  const h = { 'MCP-Protocol-Version': rev, 'Mcp-Method': 'tools/call', 'Mcp-Name': modern.name };
  assert.equal((await send({ ...h, 'Mcp-Name': 'ensure_work' }, modern)).status, 400);
  const current = await send(h, modern);
  assert.equal(current.status, 200);
  assert.match(await current.text(), /structuredContent/);
  const r = await send({ 'MCP-Protocol-Version': '2025-11-25' }, params);
  assert.match(r.headers.get('content-type'), /application\/json/);
  const text = await r.text();
  const out = JSON.parse(text.match(/^data: (.+)$/m)?.[1] ?? text);
  assert.equal(out.id, 'request-id');
  assert.equal(out.result.isError, false);
  await db
    .prepare("UPDATE agent_clients SET scopes='[\"list_active_works\"]' WHERE agent_id='alpha'")
    .run();
  assert.ok((await rpc('tools/call', params)).error);
  assert.equal((await rpc('tools/list')).result.tools.length, 1);
  assert.equal((await rpc('tools/list', {}, 'beta')).result.tools.length, 10);
  assert.equal(
    (await rpc('tools/call', params, 'beta')).result.structuredContent.work_id,
    out.result.structuredContent.work_id,
  );
});

test('one unfiltered subscription renews in place, expiry suppresses push and preserves Pull', async (t) => {
  let checks = 0;
  const app = await runtime({
    bindings: {
      LOCAL_PIN_ENABLED: 'true',
      LOCAL_USER: 'owner',
      LOCAL_PIN: 'pin',
      HOOK_KEY: randomBytes(32).toString('base64'),
      HOOK_HOST: 'receiver.example.org',
      HOOK_MAX_TTL_MS: '180000',
    },
    serviceBindings: {
      HOOK_TRANSPORT: async (req) => {
        checks++;
        return Response.json({ challenge: (await req.json()).challenge });
      },
    },
  });
  t.after(() => app.close());
  const { rpc, db } = app;
  const sub = {
    name: 'decision.created',
    arguments: {},
    delivery: {
      mode: 'webhook',
      url: 'https://receiver.example.org/test',
      secret: 'whsec_' + randomBytes(32).toString('base64'),
    },
  };
  const subscribe = async (ttlMs) => (await rpc('events/subscribe', { ...sub, ttlMs })).result;
  const { one } = read(db);
  const row = () => one('SELECT * FROM event_subscriptions');
  const first = await subscribe(3600000),
    before = await row();
  assert.equal(Date.parse(first.refreshBefore) - before.verified_at, 180000);
  assert.equal(before.filters_json, '{}');
  assert.equal((await subscribe(60000)).id, first.id);
  const renewal = await row();
  assert.equal(renewal.generation, before.generation);
  assert.equal(renewal.key_version, 2);
  assert.ok(renewal.refresh_before < before.refresh_before);
  await db.prepare('UPDATE event_subscriptions SET refresh_before=0').run();
  const run = async (name, args = {}) =>
    (await rpc('tools/call', { name, arguments: args })).result.structuredContent;
  const w = await run('ensure_work', { title: 'test', dedup_key: 'ttl', idempotency_key: 'ttl' });
  const c = await run('create_cue', {
    ...w,
    idempotency_key: 'cue',
    question: '確認しますか',
    facts: [
      {
        fact_type: 'quote',
        quote_or_fact: '架空',
        source_id_or_url: 'test',
        source_label: 'test',
        observed_at: '2026-01-01T00:00:00Z',
      },
    ],
    will_change: ['案'],
    will_not_touch: ['原本'],
    allowed_operations: [],
    forbidden_operations: ['send'],
  });
  const headers = { 'X-Human-Pin': 'pin' };
  const answer = await app.human(
    { ...w, ...c, action_type: 'proceed', idempotency_key: 'human' },
    headers,
  );
  assert.equal(answer.status, 200);
  const { decision_id } = await answer.json();
  assert.equal((await (await app.human(undefined, headers)).json()).health.active_subscriptions, 0);
  assert.equal(await one('SELECT * FROM event_outbox'), null);
  assert.equal((await run('list_pending_decisions')).pending[0].decision_id, decision_id);
  assert.equal((await subscribe()).id, first.id);
  assert.notEqual((await row()).generation, before.generation);
  assert.equal(checks, 2);
  assert.equal((await one('SELECT count(*) n FROM event_subscriptions')).n, 1);
  assert.equal(await one('SELECT * FROM event_outbox'), null);
  assert.equal((await run('list_pending_decisions')).pending.length, 1);
});
