import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqlite, seed, scopes } from './support.ts';
import { adapters, assess, evaluate } from '../src/models.ts';
import { invoke } from '../src/core/index.ts';
import { read } from '../src/db/index.ts';
test('non-blocking assessments, raw probabilities and failure isolation', async (t) => {
  const db = sqlite();
  await seed(db);
  t.after(() => db.close());
  const a = { owner: 'owner', agent: 'alpha', scopes },
    { all } = read(db);
  const w = await invoke(db, a, 'ensure_work', {
    dedup_key: 'test',
    title: 'example',
    idempotency_key: '1',
  });
  const barrier = Promise.withResolvers();
  const answer = (q, confidence) => ({
    answers: Object.fromEntries(
      Object.entries(q).map(([k, v]) => [
        k,
        {
          choice: Object.keys(v.criteria)[0],
          confidence,
          probabilities: Object.fromEntries(
            Object.keys(v.criteria).map((c, i) => [c, i === 0 ? 0.8 : i === 1 ? 0.2 : 0]),
          ),
        },
      ]),
    ),
  });
  const env = {
    DB: db,
    PROJECT: 'demo',
    MASK: () => 'masked',
    AI: {
      async run(m, { state, questions }, opts) {
        assert.equal(state, 'masked');
        await barrier.promise;
        return { ...answer(questions, 0.45), usage: { input_tokens: 7 } };
      },
    },
    GCP: {
      async fetch(url, init) {
        const b = JSON.parse(init.body);
        assert.ok(url.endsWith('/locations/global/decisions'));
        assert.equal(init.redirect, 'error');
        assert.equal(b.input, 'masked');
        assert.equal(b.model, 'gemini-decision-2');
        assert.ok(init.signal);
        return Response.json({ ...answer(b.questions, 0.8), usage: { total_input_tokens: 9 } });
      },
    },
  };
  let wait;
  const ctx = {
    waitUntil(p) {
      wait = p;
    },
  };
  const cuedAt = Date.now();
  const c = await invoke(
    db,
    a,
    'create_cue',
    {
      ...w,
      idempotency_key: '2',
      question: 'private',
      facts: [
        {
          fact_type: 'quote',
          quote_or_fact: 'fact',
          source_id_or_url: 'test',
          source_label: 'test',
          observed_at: '2026-01-01T00:00:00Z',
        },
      ],
      will_change: ['draft'],
      will_not_touch: ['send'],
      allowed_operations: [],
      forbidden_operations: ['send'],
    },
    (r) => ctx.waitUntil(evaluate(env, r)),
  );
  assert.ok(c.cue_id && wait);
  barrier.resolve();
  await wait;
  const rows = await all('SELECT * FROM assessments ORDER BY provider');
  assert.equal(rows.length, 2);
  assert.ok(
    rows.every(
      (r) => Number.isSafeInteger(r.created_at) && r.created_at >= cuedAt && r.created_at <= Date.now(),
    ),
  );
  assert.deepEqual(
    rows.map((r) => JSON.parse(r.usage).input_tokens),
    [9, 7],
  );
  assert.deepEqual(
    rows.map((r) => JSON.parse(r.answers).gate_verdict.confidence),
    [0.8, 0.45],
  );
  assert.ok(rows.every((r) => JSON.parse(r.answers).gate_verdict.top_probability === 0.8));
  for (const status of [429, 503]) {
    const m = adapters({ ...env, GCP: { fetch: async () => new Response(null, { status }) } })[1];
    await assess(db, { ...m, provider: 'test' + status }, c, 'masked');
  }
  await assess(
    db,
    { provider: 'timeout', model_id: 'mock', run: () => new Promise(() => {}) },
    c,
    'masked',
  );
  assert.equal(
    (await all('SELECT * FROM assessments WHERE created_at>=? AND error IS NOT NULL', cuedAt)).length,
    3,
  );
  assert.deepEqual(
    (await all('SELECT error FROM assessments WHERE error IS NOT NULL ORDER BY rowid')).map(
      (r) => r.error,
    ),
    ['HTTP_429', 'HTTP_503', 'TIMEOUT'],
  );
});
import { runtime } from './support.ts';
import { demo } from './demo.ts';
test('Worker waitUntil saves both results after returning cue', async (t) => {
  const gate = Promise.withResolvers();
  const requests = [];
  const app = await runtime(
    {
      serviceBindings: {
        MODEL: async (req) => {
          const body = await req.json();
          requests.push(body);
          await gate.promise;
          const answers = Object.fromEntries(
            Object.entries(body.questions).map(([name, q]) => {
              const keys = Object.keys(q.criteria);
              return [
                name,
                {
                  choice: keys[0],
                  confidence: 1,
                  probabilities: Object.fromEntries(keys.map((k, i) => [k, i ? 0 : 1])),
                },
              ];
            }),
          );
          return Response.json({ answers, usage: { input_tokens: 10 } });
        },
      },
    },
    'test/model-worker.ts',
  );
  t.after(() => app.close());
  const c = await demo(app);
  const results = () => read(app.db).all('SELECT * FROM assessments WHERE cue_id=?', c.cue_id);
  assert.equal((await results()).length, 0);
  gate.resolve();
  for (let i = 0; i < 80 && (await results()).length < 2; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests.length, 2);
  assert.equal(requests.find((r) => r.input)?.input, 'masked only');
  assert.equal(requests.find((r) => r.state)?.state, 'masked only');
  assert.deepEqual(
    (await results()).map((x) => x.error),
    [null, null],
  );
});
