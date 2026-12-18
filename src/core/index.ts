import { read, atomic, requireThat as check, type Row, type Actor, type Tx } from '../db/index.ts';
import { schemas, human } from './guards.ts';
import { ensure, notes } from './work.ts';
import { cue, current } from './cue.ts';
import { decide } from './decision.ts';
import { execute, executionSnapshot } from './execution.ts';
export function expand(r: Row) {
  const out = { ...r };
  delete out.before_state;
  for (const k of [
    'body',
    'external_ref',
    'confirmed_state',
    'latest_artifact_refs',
    'checked_target_version',
    'evidence',
    'reconciliation',
  ])
    if (typeof out[k] === 'string') out[k] = JSON.parse(out[k]);
  const { body, ...fields } = out;
  return { ...body, ...fields };
}
export async function expire(db: D1Database, owner: string) {
  const now = Date.now(),
    due = "actor_user_id=? AND delivery_status='leased' AND lease_expires_at<=?";
  if (!(await read(db).one('SELECT 1 FROM decisions WHERE ' + due, owner, now))) return;
  await db.batch([
    db.prepare('UPDATE users SET seq=seq+1 WHERE user_id=?').bind(owner),
    db
      .prepare(
        "UPDATE executions SET status='unknown' WHERE status IN ('leased','running') AND execution_id IN (SELECT active_execution_id FROM decisions WHERE " +
          due +
          ')',
      )
      .bind(owner, now),
    db
      .prepare("UPDATE decisions SET delivery_status='needs_reconciliation' WHERE " + due)
      .bind(owner, now),
  ]);
}
export async function invoke(
  db: D1Database,
  a: Actor,
  op: string,
  input: Row,
  after?: (r: Row) => void,
) {
  const { owner, agent } = a,
    { one, all } = read(db);
  check(
    agent ? Object.hasOwn(schemas, op) && a.scopes.includes(op) : op === 'submit_decision',
    'FORBIDDEN',
  );
  const schema = agent ? schemas[op as keyof typeof schemas] : human;
  const parsed = schema.safeParse(input);
  check(parsed.success, op.endsWith('_cue') ? 'MISSING_EVIDENCE_OR_SCOPE' : 'INVALID_ARGUMENT', {
    fields: parsed.error?.issues.map((i) => i.path.join('.')),
  });
  const x: Row = parsed.data;
  if (op === 'list_active_works')
    return {
      works: (
        await all(
          "SELECT * FROM works WHERE owner_user_id=? AND json_extract(confirmed_state,'$.suppression.state')!='resolved_elsewhere'",
          owner,
        )
      ).map(expand),
    };
  if (['get_work_context', 'list_pending_decisions', 'reconcile_execution'].includes(op))
    await expire(db, owner);
  if (op === 'list_pending_decisions') {
    const rows = await all(
      "SELECT d.* FROM decisions d JOIN works w USING(work_id) WHERE actor_user_id=? AND validity='active' AND (target_agent_id IS NULL OR target_agent_id=?) AND (delivery_status='needs_reconciliation' OR (delivery_status='pending_pickup' AND effective_confirmed_state_version=w.confirmed_state_version)) ORDER BY decided_at",
      owner,
      agent,
    );
    await db
      .prepare(
        "UPDATE agent_clients SET last_pull_at=? WHERE agent_id=? AND owner_user_id=? AND status='active'",
      )
      .bind(Date.now(), agent, owner)
      .run();
    const needs_reconciliation = rows
      .filter((r) => r.delivery_status === 'needs_reconciliation')
      .map((r) => ({
        decision_id: r.decision_id,
        execution_id: r.active_execution_id,
        work_id: r.work_id,
      }));
    return {
      pending: rows.filter((r) => r.delivery_status === 'pending_pickup').map(expand),
      needs_reconciliation,
      reconciliation_count: needs_reconciliation.length,
    };
  }
  const lookup = 'SELECT * FROM works WHERE owner_user_id=? AND work_id=?';
  if (op === 'get_work_context') {
    const w = await one(lookup, owner, x.work_id);
    check(w, 'FORBIDDEN');
    return {
      work: expand(w),
      revisions: (
        await all(
          'SELECT r.* FROM cue_revisions r JOIN cues c USING(cue_id) WHERE c.work_id=? AND r.revision<c.revision ORDER BY r.created_at DESC',
          x.work_id,
        )
      ).map(expand),
      notes: (await all('SELECT * FROM work_agent_notes WHERE work_id=?', x.work_id)).map(expand),
      cues: (await all(current, x.work_id)).map(expand),
      decisions: (
        await all('SELECT * FROM decisions WHERE work_id=? ORDER BY decided_at DESC', x.work_id)
      ).map(expand),
      executions: (
        await all(
          'SELECT e.* FROM executions e JOIN decisions d USING(decision_id) WHERE d.work_id=? ORDER BY e.created_at DESC, e.rowid DESC',
          x.work_id,
        )
      ).map(expand),
    };
  }
  return atomic(
    db,
    a,
    op,
    x,
    async (t: Tx, snapshot) => {
      if (op === 'ensure_work') return ensure(t, x);
      if (x.decision_id) return execute(t, x, snapshot);
      const w = await t.one(lookup, owner, x.work_id ?? null);
      check(w, 'FORBIDDEN');
      if (op === 'update_work_notes') return notes(t, x);
      if (op === 'submit_decision') return decide(t, x, w);
      check(op.endsWith('_cue'), 'FORBIDDEN');
      return cue(t, x, w);
    },
    after,
    x.decision_id ? executionSnapshot(x) : undefined,
  );
}
