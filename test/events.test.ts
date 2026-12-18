import { advertiseEvents } from '../src/mcp/initialize.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes, createHmac } from 'node:crypto';
import { runtime } from './support.ts';
import { drain } from '../src/events.ts';
import { read } from '../src/db/index.ts';

test('events via workerd and a loopback receiver', async (t) => {
  const key = randomBytes(32),
    next = randomBytes(32),
    seen = [];
  let code = 200;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const b of req) raw += b;
    const h = req.headers,
      body = JSON.parse(raw);
    const signatures = [key, next].map(
      (k) =>
        'v1,' +
        createHmac('sha256', k)
          .update(h['webhook-id'] + '.' + h['webhook-timestamp'] + '.' + raw)
          .digest('base64'),
    );
    seen.push({
      path: req.url,
      h,
      body,
      valid: h['webhook-signature'].split(' ').every((s) => signatures.includes(s)),
    });
    if (req.url === '/redirect') {
      res.writeHead(307, { location: 'http://127.0.0.1:' + server.address().port + '/blocked' });
      res.end();
      return;
    }
    if (body.type === 'verification') {
      res.end(JSON.stringify({ challenge: req.url === '/bad' ? 'wrong' : body.challenge }));
      return;
    }
    res.writeHead(code);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const transport = async (req) => {
    const u = new URL(req.url);
    assert.equal(u.hostname, 'receiver.example.org');
    return fetch('http://127.0.0.1:' + server.address().port + u.pathname, {
      method: 'POST',
      body: await req.text(),
      headers: Object.fromEntries(req.headers),
      redirect: 'error',
    });
  };
  const app = await runtime({ serviceBindings: { HOOK_TRANSPORT: transport } });
  t.after(() => app.close());
  const { rpc, db } = app,
    { all, one } = read(db);
  const init = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.deepEqual(init.result.capabilities.events, {});
  assert.ok((await rpc('server/discover')).result.capabilities.events);
  assert.equal((await rpc('tools/list')).result.tools.length, 10);
  assert.equal((await rpc('events/list')).result.events[0].name, 'decision.created');
  const subscribe = (url = 'https://receiver.example.org/ok', k = key, agent = 'alpha') =>
    rpc(
      'events/subscribe',
      {
        name: 'decision.created',
        arguments: {},
        ttlMs: 120000,
        delivery: { mode: 'webhook', url, secret: 'whsec_' + k.toString('base64') },
      },
      agent,
    );
  for (const u of [
    'http://receiver.example.org/',
    'https://localhost',
    'https://127.1',
    'https://[::1]',
    'https://169.254.169.254/',
    'https://user@receiver.example.org',
    'https://receiver.example.org.evil.test',
  ])
    assert.ok((await subscribe(u)).error);
  assert.equal(seen.length, 0);
  assert.equal((await subscribe('https://receiver.example.org/bad')).error.code, -32015);
  const first = await subscribe();
  assert.ok(first.result, JSON.stringify(first));
  assert.ok(Date.parse(first.result.refreshBefore) > Date.now());
  assert.equal((await subscribe()).result.id, first.result.id);
  assert.equal(seen.length, 2);
  assert.equal((await subscribe(undefined, next)).result.id, first.result.id);
  assert.ok((await subscribe('https://receiver.example.org/redirect')).error);
  assert.ok(!seen.some((r) => r.path === '/blocked'));
  const other = await subscribe(undefined, key, 'beta');
  assert.notEqual(other.result.id, first.result.id);
  assert.equal((await all('SELECT * FROM event_subscriptions')).length, 2);
  const tool = async (name, x) =>
    (await rpc('tools/call', { name, arguments: { ...x, idempotency_key: crypto.randomUUID() } })).result
      .structuredContent;
  async function create(action_type = 'proceed') {
    const w = await tool('ensure_work', { title: 'private', dedup_key: crypto.randomUUID() });
    const c = await tool('create_cue', {
      ...w,
      question: 'secret',
      facts: [
        {
          fact_type: 'quote',
          quote_or_fact: 'fact',
          source_id_or_url: 'test',
          source_label: 'test',
          observed_at: '2026-01-01T00:00:00Z',
        },
      ],
      allowed_operations: [],
      forbidden_operations: ['send'],
      will_change: ['draft'],
      will_not_touch: ['signature'],
    });
    const r = await app.human({ ...w, ...c, action_type, idempotency_key: crypto.randomUUID() });
    assert.equal(r.status, 200);
    const { decision_id } = await r.json();
    for (let i = 0; i < 80; i++) {
      if (
        !(await one(
          "SELECT 1 FROM event_outbox WHERE decision_id=? AND status='pending' AND last_http_status IS NULL",
          decision_id,
        ))
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return all('SELECT * FROM event_outbox WHERE decision_id=?', decision_id);
  }
  assert.equal((await create('mute')).length, 0);
  await t.test('outbox and delivery both require a matching event name', async () => {
    const setName = (id, name) =>
      db
        .prepare('UPDATE event_subscriptions SET event_name=? WHERE subscription_id=?')
        .bind(name, id)
        .run();
    await setName(other.result.id, 'cue.created');
    const rows = await create();
    assert.deepEqual(
      rows.map((r) => r.subscription_id),
      [first.result.id],
    );
    await setName(first.result.id, 'cue.created');
    await db
      .prepare("UPDATE event_outbox SET status='pending',next_attempt_at=0 WHERE event_id=?")
      .bind(rows[0].event_id)
      .run();
    const count = seen.length;
    await (await app.mf.getWorker()).scheduled({ cron: '* * * * *' });
    assert.equal(
      (await one('SELECT status FROM event_outbox WHERE event_id=?', rows[0].event_id)).status,
      'skipped',
    );
    assert.equal(seen.length, count);
    for (const id of [first.result.id, other.result.id]) await setName(id, 'decision.created');
  });
  const sent = await create();
  assert.equal(sent.length, 2);
  assert.ok(
    sent.every((r) => r.status === 'sent'),
    JSON.stringify(sent),
  );
  assert.equal(sent[0].event_id, sent[1].event_id);
  for (const { body, h, valid } of seen) {
    assert.ok(valid);
    if (!body.type) {
      assert.deepEqual(Object.keys(body.data).sort(), ['decision_id', 'work_id']);
      assert.equal(h['webhook-id'], body.eventId);
      assert.equal(body.cursor, null);
    }
  }
  assert.ok(seen.some((r) => r.h['webhook-signature'].includes(' ')));
  await rpc('events/unsubscribe', { id: other.result.id }, 'beta');
  code = 503;
  const [transient] = await create();
  assert.equal(transient.status, 'pending');
  const original = seen.at(-1);
  await new Promise((resolve) => setTimeout(resolve, 1100));
  code = 200;
  const worker = await app.mf.getWorker();
  await worker.scheduled({ cron: '* * * * *' });
  for (let i = 0; i < 60; i++) {
    if (
      (await one('SELECT status FROM event_outbox WHERE event_id=?', transient.event_id)).status ===
      'sent'
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const repeat = seen.at(-1);
  assert.deepEqual(original.body, repeat.body);
  assert.notEqual(original.h['webhook-timestamp'], repeat.h['webhook-timestamp']);
  assert.notEqual(original.h['webhook-signature'], repeat.h['webhook-signature']);
  assert.ok(repeat.valid);
  await t.test('renewal between signing and dispatch retains pending event for re-signing', async () => {
    const n = seen.length;
    await db
      .prepare("UPDATE event_outbox SET next_attempt_at=0,status='pending' WHERE event_id=?")
      .bind(transient.event_id)
      .run();
    let reads = 0;
    const racingDB = {
      batch: (q) => db.batch(q),
      prepare(sql) {
        if (!sql.startsWith('SELECT s.* FROM event_subscriptions')) return db.prepare(sql);
        return {
          bind: (...args) => ({
            first: async () => {
              if (++reads === 2)
                assert.equal((await subscribe(undefined, next)).result.id, first.result.id);
              return one(sql, ...args);
            },
          }),
        };
      },
    };
    const bindings = await app.mf.getBindings();
    await drain({
      DB: racingDB,
      HOOK_HOST: 'receiver.example.org',
      HOOK_KEY: bindings.HOOK_KEY,
      HOOK_TRANSPORT: { fetch: transport },
    });
    assert.equal(reads, 2);
    assert.equal(seen.length, n);
    assert.equal(
      (await one('SELECT status FROM event_outbox WHERE event_id=?', transient.event_id)).status,
      'pending',
    );
    await worker.scheduled({ cron: '* * * * *' });
    assert.equal(seen.length, n + 1);
    assert.equal(seen.at(-1).body.eventId, transient.event_id);
    assert.ok(seen.at(-1).valid);
  });
  await t.test(
    'parallel retries, revocation and resubscription do not replay stale events',
    async () => {
      const row = await one(
        'SELECT * FROM event_subscriptions WHERE subscription_id=?',
        first.result.id,
      );
      assert.ok(!row.callback_url.includes('receiver.example.org'));
      assert.ok(!row.signing_secret_enc.includes(key.toString('base64')));
      const replay = async () => {
        const n = seen.length;
        await db
          .prepare("UPDATE event_outbox SET next_attempt_at=0,status='pending' WHERE event_id=?")
          .bind(transient.event_id)
          .run();
        await Promise.all([
          worker.scheduled({ cron: '* * * * *' }),
          worker.scheduled({ cron: '* * * * *' }),
        ]);
        return seen.length - n;
      };
      assert.equal(await replay(), 1);
      await db.prepare("UPDATE agent_tokens SET revoked_at=1 WHERE agent_id='alpha'").run();
      assert.equal(await replay(), 0);
      await db.prepare("UPDATE agent_tokens SET revoked_at=NULL WHERE agent_id='alpha'").run();
      await rpc('events/unsubscribe', { id: first.result.id });
      assert.equal((await subscribe()).result.id, first.result.id);
      assert.equal(await replay(), 0);
      assert.equal(
        (await one('SELECT status FROM event_outbox WHERE event_id=?', transient.event_id)).status,
        'skipped',
      );
    },
  );
  code = 413;
  const large = await create();
  assert.equal(large.length, 1);
  assert.equal(large[0].status, 'failed');
  assert.equal((await one("SELECT count(*) n FROM event_subscriptions WHERE status='active'")).n, 1);
  code = 410;
  assert.equal((await create())[0].last_http_status, 410);
  assert.equal((await one("SELECT count(*) n FROM event_subscriptions WHERE status='active'")).n, 0);
  assert.equal((await create()).length, 0);
});

test('initialize uses the response media type for SSE and JSON', async () => {
  const data = { id: 1, result: { capabilities: { tools: {} } } };
  const raw = JSON.stringify(data);
  for (const prefix of ['', ': ping\r\n\r\nid: 7\r\n', 'event: message\n']) {
    const response = await advertiseEvents(
      new Response(prefix + 'data:' + raw + '\r\n\r\n', {
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      }),
    );
    const text = await response.text();
    assert.ok(text.startsWith(prefix));
    assert.deepEqual(JSON.parse(text.match(/^data: *(.+)$/m)[1]).result.capabilities, {
      tools: {},
      events: {},
    });
  }
  const r = await advertiseEvents(Response.json(data));
  assert.deepEqual((await r.json()).result.capabilities, { tools: {}, events: {} });
});
