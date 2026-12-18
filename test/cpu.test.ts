import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { runtime, sqlite, seed, scopes } from './support.ts';
import { invoke } from '../src/core/index.ts';
const make = () => ({
  title: '架空の案件',
  dedup_key: crypto.randomUUID(),
  idempotency_key: crypto.randomUUID(),
});
const rounds = 80;
// macOS ps cumulative user + system. Includes the local D1 emulator.
function cpu(pid) {
  const clock = execFileSync('ps', ['-p', String(pid), '-o', 'time='], { encoding: 'utf8' }).trim();
  return clock.split(':').reduce((seconds, n) => 60 * seconds + Number(n), 0) * 1000;
}
test('10 SQLite and workerd CPU per warm operation', async (t) => {
  const ch = channel('child_process');
  let child;
  function capture({ process: p }) {
    p.once('spawn', () => {
      if (p.spawnfile.includes('workerd')) child = p;
    });
  }
  ch.subscribe(capture);
  const app = await runtime({
    serviceBindings: {
      HOOK_TRANSPORT: async (req) => Response.json({ challenge: (await req.json()).challenge }),
    },
  });
  ch.unsubscribe(capture);
  const db = sqlite();
  t.after(async () => {
    db.close();
    await app.close();
  });
  await seed(db);
  const actor = { agent: 'alpha', owner: 'owner', scopes };
  const start = process.cpuUsage();
  for (let i = 0; i < rounds; i++) await invoke(db, actor, 'ensure_work', make());
  const delta = process.cpuUsage(start);
  t.diagnostic('SQLite ensure_work ms ' + (delta.user + delta.system) / 1000 / rounds);
  assert.ok(child?.pid, 'workerd PID unavailable');
  const rpc = async (name, args) => {
    const r = await app.rpc('tools/call', { name, arguments: args });
    assert.equal(r.result?.isError, false);
    return r.result.structuredContent;
  };
  const w = await rpc('ensure_work', make());

  const works = [],
    cues = [],
    decisions = [],
    claims = [];
  const key = () => ({ idempotency_key: crypto.randomUUID() });
  const ops = {
    ensure_work: async (i) => {
      works[i] = await rpc('ensure_work', make());
    },
    create_cue: async (i) => {
      cues[i] = await rpc('create_cue', {
        ...works[i],
        ...key(),
        question: '確認してください',
        facts: [
          {
            fact_type: 'quote',
            quote_or_fact: '日時未定',
            source_id_or_url: '1',
            source_label: 'mock',
            observed_at: '2026-01-01T00:00:00Z',
          },
        ],
        will_change: ['時刻'],
        will_not_touch: ['本文'],
        allowed_operations: [],
        forbidden_operations: ['send'],
      });
    },
    submit_decision: async (i) => {
      const r = await app.human({ ...works[i], ...cues[i], ...key(), action_type: 'proceed' });
      assert.equal(r.status, 200);
      decisions[i] = await r.json();
    },
    list_pending_decisions: () => rpc('list_pending_decisions', {}),
    get_work_context: () => rpc('get_work_context', { work_id: w.work_id }),
    ack_decision: async (i) => {
      claims[i] = await rpc('ack_decision', {
        ...key(),
        decision_id: decisions[i].decision_id,
        ack_summary: '変更範囲は時刻のみ',
        confirmed_state_version: 0,
      });
    },
    report_execution: async (i) =>
      rpc('report_execution', {
        ...key(),
        decision_id: decisions[i].decision_id,
        execution_id: claims[i].execution_id,
        status: 'unapplied',
        evidence: {
          note: '変更なし',
          untouched_verified: ['本文'],
          applied_changes: [],
          artifact_refs: [],
        },
      }),
    'events/list': async () => assert.equal((await app.rpc('events/list')).result.events.length, 1),
    'events/subscribe + challenge': async (i) =>
      assert.ok(
        (
          await app.rpc('events/subscribe', {
            name: 'decision.created',
            delivery: {
              mode: 'webhook',
              url: 'https://receiver.example.org/' + i,
              secret: 'whsec_' + randomBytes(32).toString('base64'),
            },
          })
        ).result.id,
      ),
  };
  for (const [name, op] of Object.entries(ops)) {
    for (let n = rounds; n < rounds + 5; n++) await op(n);
    const before = cpu(child.pid);
    for (let n = 0; n < rounds; n++) await op(n);
    const avg = (cpu(child.pid) - before) / rounds;
    t.diagnostic(name + ' workerd CPU ms/op ' + avg);
    assert.ok(avg > 0 && avg < 10, 'local sample outside 0–10 ms');
  }
});
