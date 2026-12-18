import { z } from 'zod';
export const str = z.string().trim().min(1).max(4000),
  key = { idempotency_key: str.max(128) },
  work = { work_id: str },
  version = { confirmed_state_version: z.int().nonnegative() };
const fact = str.refine(
  (x) => !/^(確認済み|特になし|なし|未定|n\/a|todo|tbd|[-.。…]+)$/i.test(x.normalize('NFKC').trim()),
);
const time = z.iso.datetime({ offset: true }),
  ver = z.strictObject({ kind: str, value: str });
const source = { source_id_or_url: str, source_version: str.optional(), fact_hash: str.optional() };
const cue = {
  ...work,
  ...key,
  ...version,
  question: str,
  facts: z
    .array(
      z.strictObject({
        ...source,
        quote_or_fact: fact,
        observed_at: time,
        fact_type: str,
        source_label: str,
      }),
    )
    .min(1),
  will_change: z.array(fact).min(1),
  will_not_touch: z.array(fact).min(1),
  target_ref: z
    .strictObject({
      provider: str,
      id: str,
      url: str.optional(),
      version: ver.optional(),
      write_guard: z.enum(['expected_version', 'read_compare', 'none']),
    })
    .optional(),
  allowed_operations: z.array(str).max(1),
  forbidden_operations: z.array(str),
  presentation_mode: z.enum(['framed_proposal', 'evidence_first']).optional(),
  options: z
    .array(
      z.strictObject({ id: str, label: str, action_verb: str, is_recommended: z.boolean().optional() }),
    )
    .optional(),
  diff_summary: str.optional(),
  unverified_assumptions: z.array(str).optional(),
  side_note: str.optional(),
  non_blocking_work: str.optional(),
  continuation: z
    .strictObject({
      target_agent_id: str.optional(),
      resume_ref: str.optional(),
      next_step_hint: str.optional(),
    })
    .optional(),
  reopen_evidence: z
    .strictObject({ ...source, occurred_at: time, fact_hash: str, quote: fact })
    .optional(),
};
const evidence = z.strictObject({
  applied_changes: z.array(fact),
  untouched_verified: z.array(fact),
  artifact_refs: z.array(z.union([str, z.record(str, z.json())])),
  copyable_patch: str.optional(),
  note: fact,
});
const execution = { ...key, execution_id: str, decision_id: str, evidence };
export const schemas = {
  ensure_work: z.strictObject({
    ...key,
    title: str,
    dedup_key: str.optional(),
    external_ref: z
      .strictObject({ provider: str, id: str, title: str.optional(), url: str.optional() })
      .optional(),
  }),
  get_work_context: z.strictObject(work),
  list_active_works: z.strictObject({}),
  update_work_notes: z.strictObject({
    ...key,
    ...work,
    note_version: z.int().nonnegative(),
    summary: str,
    latest_artifact_refs: z.array(z.json()),
  }),
  create_cue: z.strictObject({ ...cue, parent_cue_id: str.optional() }),
  revise_cue: z.strictObject({ ...cue, cue_id: str, revision: z.int().positive() }),
  list_pending_decisions: z.strictObject({}),
  ack_decision: z.strictObject({ ...key, ...version, decision_id: str, ack_summary: fact }),
  report_execution: z.strictObject({
    ...execution,
    status: z.enum(['applied_in_place', 'prepared_safe_artifact', 'unapplied', 'unknown', 'failed']),
    checked_target_version: ver.optional(),
    checked_confirmed_state_version: z.int().optional(),
  }),
  reconcile_execution: z.strictObject({
    ...execution,
    resolution: z.enum(['retry', 'applied_in_place', 'prepared_safe_artifact', 'unapplied', 'failed']),
    confirmed_no_effect: z.boolean().optional(),
  }),
};
export const human = z.strictObject({
  ...key,
  ...work,
  ...version,
  cue_id: str,
  revision: z.int().positive(),
  replace_decision_id: str.optional(),
  action_type: z.enum(['proceed', 'steer', 'defer_to_pc', 'mute', 'resolve_elsewhere', 'cancel']),
  execute: z.boolean().optional(),
  instruction: str.optional(),
  selected_option_id: str.optional(),
  scope: z.enum(['one_off', 'work_wide']).optional(),
  reopen_policy: z.enum(['manual_only', 'new_source_fact']).optional(),
  reopen_condition: str.optional(),
  state_field: z.enum(['current_goal', 'standing_constraints']).optional(),
});
