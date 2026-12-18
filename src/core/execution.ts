import {
  id,
  json,
  canonical,
  requireThat as check,
  type Tx,
  type Row,
  type Snapshot,
} from '../db/index.ts';
// LEFT JOIN preserves receipt replay even if the decision is no longer actionable.
export function executionSnapshot(x: Row): Snapshot {
  return {
    select: `SELECT s.*, d.decision_id,d.cue_id,d.revision,d.validity,d.target_agent_id,
      d.effective_confirmed_state_version,d.delivery_status,d.active_execution_id,d.claimed_by,
      d.lease_expires_at,w.confirmed_state_version,e.execution_id,e.agent_id AS execution_agent,
      e.status AS execution_status
      FROM snapshot s
      LEFT JOIN decisions d ON d.actor_user_id=s.user_id AND d.decision_id=?
      LEFT JOIN works w ON w.work_id=d.work_id AND w.owner_user_id=s.user_id
      LEFT JOIN executions e ON e.execution_id=? AND e.decision_id=d.decision_id`,
    args: [x.decision_id, x.execution_id ?? null],
  };
}
export async function execute(t: Tx, x: Row, d: Row) {
  check(d.decision_id && d.confirmed_state_version != null, 'FORBIDDEN');
  check(d.validity === 'active', 'DECISION_REVOKED');
  check(!d.target_agent_id || d.target_agent_id === t.a.agent, 'FORBIDDEN');
  const fresh = d.effective_confirmed_state_version === d.confirmed_state_version;
  if (x.ack_summary) {
    check(fresh && x.confirmed_state_version === d.confirmed_state_version, 'STALE_CONFIRMED_STATE');
    check(d.delivery_status === 'pending_pickup', 'ALREADY_CLAIMED');
    const execution_id = id(),
      lease_expires_at = t.now + 300000;
    t.write(
      "UPDATE decisions SET delivery_status='leased',claimed_by=?,lease_expires_at=?,active_execution_id=? WHERE decision_id=?",
      t.a.agent,
      lease_expires_at,
      execution_id,
      d.decision_id,
    );
    t.insert('executions', {
      execution_id,
      decision_id: d.decision_id,
      agent_id: t.a.agent,
      status: 'leased',
      ack_summary: x.ack_summary,
      checked_confirmed_state_version: x.confirmed_state_version,
      created_at: t.now,
    });
    return { execution_id, lease_expires_at };
  }
  check(d.execution_id && d.active_execution_id === d.execution_id, 'INVALID_EXECUTION');
  const rec = !!x.resolution;
  if (rec)
    check(
      d.delivery_status === 'needs_reconciliation' && d.execution_status === 'unknown',
      'NOT_RECONCILABLE',
    );
  else {
    check(d.execution_agent === t.a.agent && d.claimed_by === t.a.agent, 'FORBIDDEN');
    check(
      d.delivery_status === 'leased' &&
        d.lease_expires_at > t.now &&
        ['leased', 'running'].includes(d.execution_status),
      'EXECUTION_CLOSED',
    );
  }
  const status = x.resolution ?? x.status,
    retry = status === 'retry';
  if (retry) check(fresh && x.confirmed_no_effect === true, 'RETRY_UNSAFE');
  if (status === 'applied_in_place') {
    check(
      x.evidence.applied_changes.length && x.evidence.untouched_verified.length,
      'EVIDENCE_REQUIRED',
    );
    if (!rec) {
      const b = JSON.parse(
        (await t.one(
          'SELECT body FROM cue_revisions WHERE cue_id=? AND revision=?',
          d.cue_id,
          d.revision,
        ))!.body,
      );
      check(
        fresh && x.checked_confirmed_state_version === d.confirmed_state_version,
        'STALE_CONFIRMED_STATE',
      );
      check(
        b.target_ref &&
          b.target_ref.write_guard !== 'none' &&
          x.checked_target_version &&
          canonical(x.checked_target_version) === canonical(b.target_ref.version),
        'TARGET_MISMATCH',
      );
    }
  }
  if (status === 'prepared_safe_artifact')
    check(x.evidence.copyable_patch || x.evidence.artifact_refs.length, 'EVIDENCE_REQUIRED');
  if (rec)
    t.write(
      'UPDATE executions SET status=?, reconciliation=? WHERE execution_id=?',
      retry ? 'unapplied' : status,
      json({ agent_id: t.a.agent, resolution: status, evidence: x.evidence, at: t.now }),
      d.execution_id,
    );
  else
    t.write(
      'UPDATE executions SET status=?, evidence=?, checked_target_version=? WHERE execution_id=?',
      status,
      json(x.evidence),
      json(x.checked_target_version ?? null),
      d.execution_id,
    );
  const delivery_status = retry
    ? 'pending_pickup'
    : status === 'unknown'
      ? 'needs_reconciliation'
      : status === 'failed'
        ? 'failed'
        : 'completed';
  t.write(
    'UPDATE decisions SET delivery_status=?,lease_expires_at=NULL,claimed_by=?,active_execution_id=? WHERE decision_id=?',
    delivery_status,
    retry ? null : d.claimed_by,
    retry ? null : d.execution_id,
    d.decision_id,
  );
  return { delivery_status };
}
