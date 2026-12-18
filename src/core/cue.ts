import { id, json, requireThat as check, type Tx, type Row } from '../db/index.ts';
export const current =
  'SELECT c.*,r.body,r.confirmed_state_version FROM cues c JOIN cue_revisions r USING(cue_id,revision) WHERE c.work_id=?';
export async function cue(t: Tx, x: Row, w: Row) {
  const s = JSON.parse(w.confirmed_state).suppression,
    e = x.reopen_evidence;
  check(s.state !== 'resolved_elsewhere', 'WORK_RESOLVED_ELSEWHERE');
  if (s.state === 'muted') {
    check(
      s.reopen_policy === 'new_source_fact' &&
        e &&
        Date.parse(e.occurred_at) > s.muted_at &&
        Date.parse(e.occurred_at) <= t.now,
      'WORK_MUTED',
    );
    // Include proposals since the mute, except the card currently being revised.
    const prior = await t.all(
      'SELECT r.body FROM cue_revisions r JOIN cues c USING(cue_id) WHERE c.work_id=? AND c.cue_id IS NOT ?',
      w.work_id,
      x.cue_id ?? null,
    );
    const facts: Row[] = prior.flatMap((r) => JSON.parse(r.body).facts);
    const sameSource = facts.filter((f) => f.source_id_or_url === e.source_id_or_url);
    // A new source cannot turn a forwarded copy into a new fact.
    const changed = sameSource.length
      ? sameSource.every(
          (f) =>
            f.quote_or_fact !== e.quote &&
            ((f.fact_hash && f.fact_hash !== e.fact_hash) ||
              (e.source_version && f.source_version && e.source_version !== f.source_version)),
        )
      : facts.every((f) => f.quote_or_fact !== e.quote && f.fact_hash !== e.fact_hash);
    check(
      changed &&
        x.facts.some(
          (f: Row) =>
            f.source_id_or_url === e.source_id_or_url &&
            f.quote_or_fact === e.quote &&
            f.fact_hash === e.fact_hash,
        ),
      'WORK_MUTED',
    );
  }
  check(x.confirmed_state_version === w.confirmed_state_version, 'STALE_CONFIRMED_STATE');
  const ref = x.target_ref;
  check(
    !x.allowed_operations.some((op: string) => x.forbidden_operations.includes(op)) &&
      (!ref || (x.allowed_operations.length === 1 && (ref.write_guard === 'none' || ref.version))),
    'INVALID_OPERATION',
  );
  if (x.continuation?.target_agent_id)
    check(
      await t.one(
        "SELECT 1 FROM agent_clients WHERE owner_user_id=? AND agent_id=? AND status='active'",
        t.owner,
        x.continuation.target_agent_id,
      ),
      'FORBIDDEN',
    );
  const open = await t.one(current + " AND c.status IN ('pending','deferred_to_pc')", x.work_id);
  const cue_id = x.cue_id ?? id(),
    revision = (x.revision ?? 0) + 1;
  if (x.cue_id) {
    check(open && open.cue_id === cue_id && open.revision === x.revision, 'STALE_REVISION');
    check(open.agent_id === t.a.agent, 'FORBIDDEN');
    t.write("UPDATE cues SET revision=?,status='pending' WHERE cue_id=?", revision, cue_id);
  } else {
    check(!open, 'OPEN_CUE_EXISTS', {
      existing_cue_id: open?.cue_id,
      current_revision: open?.revision,
      suggested_action: 'revise_cue',
    });
    if (x.parent_cue_id)
      check(await t.one(current + ' AND c.cue_id=?', x.work_id, x.parent_cue_id), 'INVALID_PARENT');
    t.insert('cues', {
      cue_id,
      work_id: x.work_id,
      revision,
      status: 'pending',
      agent_id: t.a.agent,
      parent_cue_id: x.parent_cue_id ?? null,
    });
  }
  const { idempotency_key, ...body } = x;
  t.insert('cue_revisions', {
    cue_id,
    revision,
    confirmed_state_version: x.confirmed_state_version,
    body: json({ ...body, revision, cue_id }),
    created_at: t.now,
  });
  return { cue_id, revision };
}
