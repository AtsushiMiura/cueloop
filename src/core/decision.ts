import { id, json, requireThat as check, type Tx, type Row } from '../db/index.ts';
import { current } from './cue.ts';
export async function decide(t: Tx, x: Row, w: Row) {
  const {
    work_id,
    cue_id,
    revision,
    action_type: action,
    replace_decision_id: replace,
    idempotency_key,
    ...rest
  } = x;
  const c = await t.one(current + ' AND c.cue_id=?', work_id, cue_id);
  let version = w.confirmed_state_version;
  check(c && c.revision === revision && x.confirmed_state_version === version, 'STALE_VERSION');
  const b = JSON.parse(c.body),
    decision_id = id();
  if (replace && action === 'defer_to_pc') {
    check(
      !(await t.one(
        "SELECT 1 FROM cues WHERE work_id=? AND status IN ('pending','deferred_to_pc')",
        work_id,
      )),
      'OPEN_CUE_EXISTS',
    );
  }
  let before = w.confirmed_state,
    rollback = false;
  if (replace) {
    const old = await t.one(
      "SELECT * FROM decisions WHERE decision_id=? AND cue_id=? AND validity='active' AND delivery_status='pending_pickup'",
      replace,
      cue_id,
    );
    check(
      old && old.effective_confirmed_state_version === version && old.revision === revision,
      'REPLACEMENT_BLOCKED',
    );
    // Even a one-off answer may have lifted suppression.
    rollback = old.before_state !== w.confirmed_state || old.scope === 'work_wide';
    if (rollback) before = old.before_state;
    t.write("UPDATE decisions SET validity='revoked' WHERE decision_id=?", replace);
  } else {
    const deferred =
      c.status === 'deferred_to_pc' &&
      (await t.one(
        "SELECT 1 FROM decisions WHERE cue_id=? AND revision=? AND action_type='defer_to_pc' AND effective_confirmed_state_version=? AND validity='active'",
        cue_id,
        revision,
        version,
      ));
    check(
      ['pending', 'deferred_to_pc'].includes(c.status) &&
        (c.confirmed_state_version === version || deferred),
      'STALE_VERSION',
    );
  }
  const stop = ['mute', 'resolve_elsewhere'].includes(action),
    run = action === 'proceed' || (action === 'steer' && x.execute === true);
  if (run && b.expires_at) {
    const exp = Date.parse(b.expires_at);
    check(Number.isNaN(exp) || exp > t.now, 'CUE_EXPIRED');
  }
  const wide = stop || x.scope === 'work_wide';
  const option = b.options?.find((o: Row) => o.id === x.selected_option_id);
  check(!x.selected_option_id || option, 'INVALID_OPTION');
  check(action !== 'steer' || x.instruction, 'INSTRUCTION_REQUIRED');
  const state = JSON.parse(before);
  const reopen = state.suppression.state === 'muted' && (action === 'proceed' || action === 'steer');
  if (reopen) state.suppression = { state: 'active' };
  if (stop)
    state.suppression = {
      state: action === 'mute' ? 'muted' : 'resolved_elsewhere',
      decision_id,
      reason: x.instruction ?? '',
      updated_at: t.now,
      muted_at: t.now,
      reopen_policy: x.reopen_policy ?? 'manual_only',
      reopen_condition: x.reopen_condition,
    };
  else if (wide) {
    check(['steer', 'proceed'].includes(action) && (x.instruction || option), 'INVALID_SCOPE');
    const item = { text: x.instruction ?? option.label, decision_id, confirmed_at: t.now };
    if (x.state_field === 'standing_constraints') state.standing_constraints.push(item);
    else state.current_goal = item;
  }
  if (wide || rollback || reopen) {
    version++;
    t.write(
      'UPDATE works SET confirmed_state=?,confirmed_state_version=? WHERE work_id=?',
      json(state),
      version,
      work_id,
    );
  }
  const status =
    action === 'defer_to_pc'
      ? 'deferred_to_pc'
      : action === 'resolve_elsewhere'
        ? 'resolved_elsewhere'
        : action === 'cancel'
          ? 'cancelled'
          : 'decided';
  t.write('UPDATE cues SET status=? WHERE cue_id=?', status, cue_id);
  const target = b.continuation?.target_agent_id ?? null,
    delivery_status = run ? 'pending_pickup' : 'not_required';
  t.insert('decisions', {
    decision_id,
    work_id,
    cue_id,
    revision,
    actor_user_id: t.owner,
    decided_at: t.now,
    action_type: action,
    scope: wide ? 'work_wide' : 'one_off',
    body: json(rest),
    before_state: before,
    effective_confirmed_state_version: version,
    delivery_status,
    target_agent_id: target,
  });
  if (run) {
    const eventId = id(),
      name = 'decision.created',
      payload = json({
        eventId,
        name,
        timestamp: new Date(t.now).toISOString(),
        data: { work_id, decision_id },
        cursor: null,
      });
    t.write(
      "INSERT INTO event_outbox(event_id,subscription_id,decision_id,event_type,payload_json,next_attempt_at,created_at,generation) SELECT ?,subscription_id,?,?,?,?,?,generation FROM event_subscriptions WHERE owner_user_id=? AND event_name=? AND status='active' AND refresh_before>? AND (? IS NULL OR agent_id=?) AND coalesce(json_extract(filters_json,'$.work_id'),?)=?",
      eventId,
      decision_id,
      name,
      payload,
      t.now,
      t.now,
      t.owner,
      name,
      t.now,
      target,
      target,
      work_id,
      work_id,
    );
  }
  return { decision_id, delivery_status, effective_confirmed_state_version: version };
}
