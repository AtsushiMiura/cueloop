import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runtime, seed, sqlite, scopes } from './support.ts';
import { invoke } from '../src/core/index.ts';
import { read } from '../src/db/index.ts';
const uuid = () => crypto.randomUUID();
const proof = {
  note: 'Verified original',
  artifact_refs: [],
  applied_changes: [],
  untouched_verified: ['body'],
};
const card = {
  question: '何時にしますか？',
  facts: [
    {
      fact_type: 'quote',
      quote_or_fact: '時間未定',
      source_id_or_url: 'mail1',
      source_label: '招待',
      observed_at: '2026-01-01T00:00:00Z',
      fact_hash: 'hash1',
    },
  ],
  will_change: ['開始時刻'],
  will_not_touch: ['署名'],
  allowed_operations: ['patch_time'],
  forbidden_operations: ['send'],
  target_ref: {
    provider: 'demo',
    id: 'dummy',
    version: { kind: 'etag', value: 'v1' },
    write_guard: 'expected_version',
  },
};
for (const mode of ['sqlite', 'worker'])
  test(mode, async (t) => {
    const app = mode === 'worker' ? await runtime() : null;
    const db = app?.db ?? sqlite();
    t.after(() => (app ? app.close() : db.close()));
    if (!app) await seed(db);
    const { one, all } = read(db);
    async function call(op, x = {}, a = 'alpha') {
      const body = ['get_work_context', 'list_active_works', 'list_pending_decisions'].includes(op)
        ? x
        : { idempotency_key: uuid(), ...x };
      if (!app)
        return invoke(
          db,
          {
            owner: a === 'foreign' ? 'other' : 'owner',
            agent: op === 'submit_decision' ? null : a,
            scopes,
          },
          op,
          body,
        );
      if (op === 'submit_decision') {
        const res = await app.human(body),
          r = await res.json();
        if (!res.ok) throw Error(r.code);
        return r;
      }
      const msg = await app.rpc('tools/call', { name: op, arguments: body }, a);
      if (msg.error) throw Error(JSON.stringify(msg.error));
      if (msg.result.isError)
        throw Error(msg.result.structuredContent?.code ?? msg.result.content[0].text);
      return msg.result.structuredContent;
    }
    const work = () => call('ensure_work', { title: '架空の依頼', dedup_key: uuid() });
    const create = async (w, extra = {}) => ({
      ...w,
      ...(await call('create_cue', { ...w, ...card, ...extra })),
    });
    const decide = (c, extra = {}) =>
      call('submit_decision', { ...c, action_type: 'proceed', ...extra });
    const ack = (d, a = 'alpha', extra = {}) =>
      call(
        'ack_decision',
        {
          decision_id: d.decision_id,
          confirmed_state_version: d.effective_confirmed_state_version,
          ack_summary: '時刻のみ変更、送信しない',
          ...extra,
        },
        a,
      );
    const report = (d, e, extra = {}, a = 'alpha') =>
      call(
        'report_execution',
        {
          decision_id: d.decision_id,
          execution_id: e.execution_id,
          status: 'unapplied',
          evidence: proof,
          ...extra,
        },
        a,
      );
    const race = async (promises) => {
      const results = await Promise.allSettled(promises);
      assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1, JSON.stringify(results));
      return results;
    };
    await t.test('01 human → pull → ack → verified report', async () => {
      const w = await work(),
        c = await create(w),
        d = await decide(c);
      if (app) {
        const r = await app.human();
        assert.equal((await r.json()).items[0].cue_id, c.cue_id);
      }
      assert.equal((await call('list_pending_decisions')).pending[0].decision_id, d.decision_id);
      const e = await ack(d);
      await assert.rejects(
        report(d, e, {
          status: 'applied_in_place',
          checked_confirmed_state_version: 0,
          evidence: { ...proof, applied_changes: ['time'] },
        }),
        /TARGET_MISMATCH/,
      );
      assert.equal(
        (
          await report(d, e, {
            status: 'applied_in_place',
            checked_target_version: card.target_ref.version,
            checked_confirmed_state_version: 0,
            evidence: { ...proof, applied_changes: ['time'] },
          })
        ).delivery_status,
        'completed',
      );
    });
    await t.test('02 partial uniqueness / evidence', async () => {
      const w = await work();
      await assert.rejects(create(w, { will_change: [' N/A '] }), /MISSING_EVIDENCE_OR_SCOPE/);
      await race([create(w), create(w)]);
      assert.equal((await all('SELECT cue_id FROM cues WHERE work_id=?', w.work_id)).length, 1);
    });
    await t.test('03 exclusive claim', async () => {
      const d = await decide(await create(await work()));
      await race([ack(d), ack(d, 'beta')]);
      assert.equal((await all('SELECT * FROM executions WHERE decision_id=?', d.decision_id)).length, 1);
    });
    await t.test('04 replace vs claim and work-wide rollback', async () => {
      for (const concurrent of [false, true]) {
        const w = await work(),
          c = await create(w),
          d = await decide(c, { scope: 'work_wide', instruction: '新しい目的' });
        const replace = () =>
          decide({ ...c, confirmed_state_version: 1 }, { replace_decision_id: d.decision_id });
        if (concurrent) await race([replace(), ack(d)]);
        else {
          await replace();
          await assert.rejects(ack(d), /DECISION_REVOKED/);
        }
        const old = await one('SELECT * FROM decisions WHERE decision_id=?', d.decision_id);
        const row = await one('SELECT * FROM works WHERE work_id=?', w.work_id);
        const revoked = old.validity === 'revoked';
        assert.equal(row.confirmed_state_version, revoked ? 2 : 1);
        assert.equal(
          JSON.parse(row.confirmed_state).current_goal?.text,
          revoked ? undefined : '新しい目的',
        );
        assert.equal(
          (await all('SELECT * FROM executions WHERE decision_id=?', d.decision_id)).length,
          revoked ? 0 : 1,
        );
      }
    });
    await t.test('05 parallel receipt replay / conflict', async () => {
      const w = await work(),
        args = { idempotency_key: uuid() };
      const [a, b] = await Promise.all([create(w, args), create(w, args)]);
      assert.deepEqual(a, b);
      await assert.rejects(create(w, { ...args, question: '変更' }), /IDEMPOTENCY_CONFLICT/);
    });
    await t.test('06 mute, resolve, defer and reopen', async () => {
      for (const action_type of ['mute', 'resolve_elsewhere', 'defer_to_pc', 'cancel']) {
        const w = await work(),
          c = await create(w),
          d = await decide(c, { action_type });
        assert.equal(d.delivery_status, 'not_required');
        assert.ok(
          !(await call('list_pending_decisions')).pending.some((r) => r.decision_id === d.decision_id),
        );
        if (action_type === 'defer_to_pc') {
          await assert.rejects(create(w), /OPEN_CUE_EXISTS/);
          await decide(c);
        }
        if (['mute', 'resolve_elsewhere'].includes(action_type)) {
          await assert.rejects(create(w), /WORK_/);
          await assert.rejects(call('revise_cue', { ...c, ...card }), /WORK_/);
        }
      }
    });
    await t.test('new_source_fact needs both newer occurrence and different content', async () => {
      const w = await work(),
        c = await create(w);
      await decide(c, { action_type: 'mute', reopen_policy: 'new_source_fact' });
      w.confirmed_state_version++;
      await new Promise((resolve) => setTimeout(resolve, 12));
      const ev = {
        source_id_or_url: 'mail1',
        occurred_at: new Date().toISOString(),
        fact_hash: 'hash1',
        quote: '時間未定',
      };
      await assert.rejects(create(w, { reopen_evidence: ev }), /WORK_MUTED/);
      const fresh = { ...ev, fact_hash: 'hash2', quote: '10時開始' };
      const facts = [{ ...card.facts[0], quote_or_fact: fresh.quote, fact_hash: fresh.fact_hash }];
      await assert.rejects(
        create(w, { facts, reopen_evidence: { ...fresh, occurred_at: '2020-01-01T00:00:00Z' } }),
        /WORK_MUTED/,
      );
      await create(w, { facts, reopen_evidence: fresh });
    });
    for (const action_type of ['proceed', 'steer']) {
      await t.test('new source → ' + action_type + ' → cancellation restores full mute', async () => {
        const w = await work();
        const context = () => call('get_work_context', { work_id: w.work_id });
        const c = await create(w, {
          facts: [
            ...card.facts,
            {
              ...card.facts[0],
              source_id_or_url: 'post1',
              quote_or_fact: '会場は未定',
              fact_hash: 'other',
            },
          ],
        });
        await decide(c, {
          action_type: 'mute',
          reopen_policy: 'new_source_fact',
          instruction: '変更があるまで静観',
        });
        const muted = (await context()).work;
        const at = muted.confirmed_state.suppression.muted_at;
        await new Promise((resolve) => setTimeout(resolve, 12));
        const propose = (
          quote,
          fact_hash,
          when = Date.now(),
          source_id_or_url = 'mail2',
          version = 1,
        ) => {
          return create(
            { ...w, confirmed_state_version: version },
            {
              reopen_evidence: {
                source_id_or_url,
                occurred_at: new Date(when).toISOString(),
                quote,
                fact_hash,
              },
              facts: [{ ...card.facts[0], source_id_or_url, quote_or_fact: quote, fact_hash }],
            },
          );
        };
        await assert.rejects(propose('新情報', 'hash2', at), /WORK_MUTED/);
        await assert.rejects(propose('時間未定', 'hash2'), /WORK_MUTED/);
        await assert.rejects(propose('新情報', 'other'), /WORK_MUTED/);
        const proposal = await propose('開始は11時', 'hash2');
        assert.deepEqual((await context()).work, muted);
        const d = await decide(proposal, { action_type, execute: true, instruction: '今回のみ再開' });
        const active = await context();
        assert.deepEqual(active.work.confirmed_state.suppression, { state: 'active' });
        assert.equal(active.work.confirmed_state_version, 2);
        assert.equal(d.effective_confirmed_state_version, 2);
        assert.equal(active.decisions[0].scope, 'one_off');
        const replacement = await decide(
          { ...proposal, confirmed_state_version: 2 },
          { action_type: 'cancel', replace_decision_id: d.decision_id },
        );
        const restored = (await context()).work;
        assert.equal(replacement.effective_confirmed_state_version, 3);
        assert.equal(restored.confirmed_state_version, 3);
        assert.deepEqual(restored.confirmed_state, muted.confirmed_state);
        await assert.rejects(propose('開始は11時', 'hash3', Date.now(), 'mail3', 3), /WORK_MUTED/);
        await assert.rejects(ack(d), /DECISION_REVOKED/);
      });
    }
    await t.test('revising PC deferral returns to pending with a flat, ordered context', async () => {
      const w = await work(),
        c = await create(w);
      const context = () => call('get_work_context', { work_id: w.work_id });
      await decide(c, { action_type: 'defer_to_pc' });
      assert.equal((await context()).cues[0].status, 'deferred_to_pc');
      const revision = await call('revise_cue', { ...c, ...card, question: '改訂版' });
      const ctx = await context();
      assert.equal(ctx.cues[0].status, 'pending');
      assert.equal(ctx.cues[0].question, '改訂版');
      assert.equal(ctx.revisions[0].question, card.question);
      for (const row of [...ctx.cues, ...ctx.revisions, ...ctx.decisions]) assert.ok(!('body' in row));
      await assert.rejects(decide(c), /STALE_VERSION/);
      const d1 = await decide({ ...w, ...revision }),
        e1 = await ack(d1);
      await report(d1, e1);
      const d2 = await decide(await create(w)),
        e2 = await ack(d2);
      await db
        .prepare('UPDATE executions SET created_at=1 WHERE execution_id=?')
        .bind(e1.execution_id)
        .run();
      assert.deepEqual(
        (await context()).executions.map((e) => e.execution_id),
        [e2.execution_id, e1.execution_id],
      );
    });
    await t.test('07 revision and state freshness', async () => {
      const w = await work(),
        c = await create(w);
      await call('revise_cue', { ...c, ...card });
      await assert.rejects(decide(c), /STALE_VERSION/);
      const d = await decide({ ...c, revision: 2 }, { scope: 'work_wide', instruction: '説明会向け' });
      await assert.rejects(ack(d, 'alpha', { confirmed_state_version: 0 }), /STALE_CONFIRMED_STATE/);
      await ack(d);
      await assert.rejects(create(w), /STALE_CONFIRMED_STATE/);
    });
    await t.test('08 lease expiry → quarantine → explicit reconciliation', async () => {
      const d = await decide(await create(await work())),
        e = await ack(d);
      await db
        .prepare('UPDATE decisions SET lease_expires_at=0 WHERE decision_id=?')
        .bind(d.decision_id)
        .run();
      assert.ok(
        (await call('list_pending_decisions')).needs_reconciliation.some(
          (r) => r.execution_id === e.execution_id,
        ),
      );
      await assert.rejects(ack(d), /ALREADY_CLAIMED/);
      await assert.rejects(report(d, e), /EXECUTION_CLOSED/);
      const recovery = {
        decision_id: d.decision_id,
        execution_id: e.execution_id,
        resolution: 'retry',
        evidence: proof,
      };
      await assert.rejects(call('reconcile_execution', recovery), /RETRY_UNSAFE/);
      await call('reconcile_execution', { ...recovery, confirmed_no_effect: true });
      const next = await ack(d);
      await report(d, next);
      await assert.rejects(report(d, next), /EXECUTION_CLOSED/);
    });
    await t.test(
      'execution snapshot scopes receipts and binds each execution to its decision',
      async () => {
        const d = await decide(await create(await work()));
        const d2 = await decide(await create(await work()));
        const key = { idempotency_key: uuid() };
        const e = await ack(d, 'alpha', key);
        await assert.rejects(ack(d, 'foreign', key), /FORBIDDEN/);
        await assert.rejects(ack(d2, 'alpha', key), /IDEMPOTENCY_CONFLICT/);
        await assert.rejects(report(d2, e), /INVALID_EXECUTION/);
        await assert.rejects(report(d, e, {}, 'foreign'), /FORBIDDEN/);
        const result = await report(d, e, key);
        assert.equal(result.delivery_status, 'completed');
        assert.deepEqual(await ack(d, 'alpha', key), e);
        assert.deepEqual(await report(d, e, key), result);
        await report(d2, await ack(d2));
      },
    );
    await t.test('09 owner / agent / PAT and human separation', async () => {
      const w = await work(),
        c = await create(w, { continuation: { target_agent_id: 'alpha' } }),
        d = await decide(c);
      await assert.rejects(call('get_work_context', { work_id: w.work_id }, 'foreign'), /FORBIDDEN/);
      await assert.rejects(ack(d, 'beta'), /FORBIDDEN/);
      const e = await ack(d);
      await assert.rejects(report(d, e, {}, 'beta'), /FORBIDDEN/);
      await assert.rejects(
        invoke(db, { agent: 'alpha', owner: 'owner', scopes }, 'submit_decision', c),
        /FORBIDDEN/,
      );
      const note = { work_id: w.work_id, note_version: 0, summary: 'memo', latest_artifact_refs: [] };
      await Promise.all(['alpha', 'beta'].map((a) => call('update_work_notes', note, a)));
      await assert.rejects(call('update_work_notes', note), /STALE_NOTE/);
      assert.equal((await call('get_work_context', { work_id: w.work_id })).notes.length, 2);
      if (app) {
        assert.equal((await app.human(c, { Authorization: 'Bearer ' + app.pats.alpha })).status, 401);
        assert.equal((await app.human(c, { Origin: 'https://invalid.test' })).status, 403);
        await db.prepare("UPDATE agent_tokens SET revoked_at=1 WHERE agent_id='beta'").run();
        assert.equal(
          (
            await app.mf.dispatchFetch(new URL('/mcp', await app.mf.ready), {
              headers: { authorization: 'Bearer ' + app.pats.beta },
            })
          ).status,
          401,
        );
      }
    });
  });
