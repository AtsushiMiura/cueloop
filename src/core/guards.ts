import { z } from 'zod';
export const str = z.string().trim().min(1).max(4000),
  key = {
    idempotency_key: str
      .max(128)
      .describe(
        'Unique key per distinct write attempt (1-128 chars). Reuse only when retrying the exact same payload.',
      ),
  },
  work = { work_id: str.describe('CueLoop work_id returned by ensure_work or list_active_works.') },
  version = {
    confirmed_state_version: z
      .int()
      .nonnegative()
      .describe('Latest work.confirmed_state_version read from get_work_context.'),
  };
const fact = str.refine(
  (x) => !/^(確認済み|特になし|なし|未定|n\/a|todo|tbd|[-.。…]+)$/i.test(x.normalize('NFKC').trim()),
);
const time = z.iso.datetime({ offset: true }),
  ver = z
    .strictObject({
      kind: str.describe('Version token type, e.g. updated_at, change_key, etag, or latest_message_id.'),
      value: str.describe('Exact version token observed when reading the target.'),
    })
    .describe('Observed version of the external target used to prevent stale overwrites.');
const source = {
  source_id_or_url: str.describe(
    'Clickable https:// URL of the source item when available; otherwise a stable source identifier.',
  ),
  source_version: str.optional().describe('Optional version/etag of the source item.'),
  fact_hash: str.optional().describe('Optional digest of the fact for muted-work reopen comparison.'),
};
const optionItem = z.strictObject({
  id: str.describe('Unique option ID within this cue (no duplicates).'),
  label: str.describe('Short concrete option label.'),
  action_verb: str.describe('Concrete action verb shown on the confirm button (e.g. 反映する, 下書き更新, 準備する).'),
  is_recommended: z
    .boolean()
    .optional()
    .describe('Set true on at most one option to indicate your recommended default.'),
  effect: fact
    .optional()
    .describe(
      'Specific outcome and exact destination for this single operation (e.g. "Append the reverse-scheduled milestones to Task #47 description").',
    ),
  draft_preview: str
    .optional()
    .describe(
      'Exact text, patch snippet, milestone table, or message draft that will be written/prepared if this option is chosen.',
    ),
});
const cue = {
  ...work,
  ...key,
  ...version,
  question: str.describe(
    'Single concrete decision or steering point for the human. Never ask an open-ended "What should I do?" without a hypothesis and concrete downstream action.',
  ),
  proposal_summary: str
    .optional()
    .describe(
      'Recommended chief-of-staff proposal in 1-2 sentences: what you recommend doing next and why, so the human can approve or steer in one sentence.',
    ),
  facts: z
    .array(
      z.strictObject({
        ...source,
        quote_or_fact: fact.describe('Observed primary fact or direct excerpt from the source. No placeholders.'),
        observed_at: time.describe('ISO 8601 timestamp with timezone offset when this fact was observed.'),
        fact_type: str.describe('Category such as quote, schedule, deadline, task_state, or diff.'),
        source_label: str.describe('Human-readable label of where the fact came from (e.g. Task #47, Meeting minutes).'),
      }),
    )
    .min(1)
    .describe('Primary facts grounding this cue. Always include clickable https:// URLs in source_id_or_url when available.'),
  will_change: z
    .array(fact)
    .min(1)
    .describe(
      'Concrete changes and exact destination for this single primary operation (1 cue = 1 target / 1 primary operation). Avoid vague phrases like "prepare a memo" without naming where it lands.',
    ),
  will_not_touch: z
    .array(fact)
    .min(1)
    .describe('Explicit safety boundary: what will NOT be modified, sent, or overwritten.'),
  target_ref: z
    .strictObject({
      provider: str.describe('External system name (e.g. tracker, mail, chat, docs).'),
      id: str.describe('Target item identifier in the external system.'),
      label: str.optional().describe('Human-readable destination label shown in the UI (e.g. "Task #47").'),
      url: str.optional().describe('Clickable https:// URL to open the target item directly.'),
      version: ver.optional(),
      write_guard: z
        .enum(['expected_version', 'read_compare', 'none'])
        .describe(
          'Concurrency guard before modifying the target. Use expected_version or read_compare for in-place updates; none forbids in-place writes and still requires 1 explicit allowed_operations entry.',
        ),
    })
    .optional()
    .describe(
      'Single primary external target to be updated or prepared against. Omit when creating a brand-new draft/artifact with no existing target version.',
    ),
  allowed_operations: z
    .array(str)
    .max(1)
    .describe(
      '0 or 1 concrete operation permitted after approval (1 cue = 1 primary operation, e.g. ["patch_issue"], ["update_draft"], ["prepare_message_draft"]). Required (length 1) when target_ref is set; empty means no external mutation.',
    ),
  forbidden_operations: z
    .array(str)
    .describe('Explicitly forbidden operations (must not overlap with allowed_operations), e.g. ["send", "replace_body"].'),
  presentation_mode: z
    .enum(['framed_proposal', 'evidence_first'])
    .optional()
    .describe(
      'Use "framed_proposal" (default) when presenting a clear recommended plan for quick approval/steering. Use "evidence_first" when premises, goals, or audience shifted and raw facts/diffs must appear before the question and options.',
    ),
  options: z
    .array(optionItem)
    .refine((opts) => new Set(opts.map((o) => o.id)).size === opts.length, {
      message: 'Option IDs must be unique',
    })
    .refine((opts) => opts.filter((o) => o.is_recommended).length <= 1, {
      message: 'At most one option may be marked is_recommended',
    })
    .optional()
    .describe(
      'Concrete choices with unique IDs and at most one is_recommended=true. Even for confirm/adjust cards, provide the recommended option with effect (and draft_preview when writing text) plus any real alternative.',
    ),
  diff_summary: str
    .optional()
    .describe('What changed since the prior state/meeting/message, and why a decision is needed now.'),
  unverified_assumptions: z
    .array(str)
    .optional()
    .describe('Unverified assumptions that would change the next step if wrong.'),
  expires_at: time
    .optional()
    .describe(
      'Optional ISO 8601 timestamp with timezone offset indicating the final time this decision remains valid (distinct from project delivery deadline). After this time, execution is blocked until revised.',
    ),
  side_note: str.optional().describe('Optional low-priority observation outside the main decision.'),
  non_blocking_work: str
    .optional()
    .describe('Work the agent can continue autonomously even while waiting or deferred to PC.'),
  continuation: z
    .strictObject({
      target_agent_id: str.optional().describe('Optional active agent_id to exclusively claim the decision.'),
      resume_ref: str.optional().describe('Opaque reference helping the agent resume context.'),
      next_step_hint: str.optional().describe('Short hint for the post-approval execution step.'),
    })
    .optional(),
  reopen_evidence: z
    .strictObject({
      ...source,
      occurred_at: time.describe('Original event/update timestamp (> muted_at and <= now).'),
      fact_hash: str.describe('Hash matching the corresponding fact in facts[].'),
      quote: fact.describe('Quote matching quote_or_fact in facts[].'),
    })
    .optional()
    .describe('Required only when reopening a muted work whose reopen_policy is new_source_fact.'),
};
const evidence = z
  .strictObject({
    applied_changes: z.array(fact).describe('Concrete list of changes applied (empty array if unapplied).'),
    untouched_verified: z.array(fact).describe('Concrete items verified untouched.'),
    artifact_refs: z
      .array(z.union([str, z.record(str, z.json())]))
      .describe('Direct https:// URLs or structured refs ({label, url, provider, id}) to created/updated artifacts or target rooms.'),
    copyable_patch: str
      .optional()
      .describe('Minimal copy-ready snippet or message body ONLY (keep target URLs in artifact_refs, not inside the copyable body).'),
    note: fact.describe('Concise human-readable summary of execution outcome or stop reason.'),
  })
  .describe('Observable execution proof shown in the human Results tab.');
const execution = {
  ...key,
  execution_id: str.describe('execution_id returned by ack_decision.'),
  decision_id: str.describe('decision_id being reported or reconciled.'),
  evidence,
};
export const schemas = {
  ensure_work: z.strictObject({
    ...key,
    title: str.describe('Short work/project title shown at the top of CueLoop cards.'),
    dedup_key: str
      .optional()
      .describe('Stable deduplication key when no external_ref exists. Never switch keys on an existing work.'),
    external_ref: z
      .strictObject({
        provider: str.describe('External system name (e.g. tracker, docs, mail).'),
        id: str.describe('Stable external ID (e.g. TASK-47).'),
        title: str.optional().describe('Optional external item title.'),
        url: str.optional().describe('Optional clickable https:// URL of the external item.'),
      })
      .optional()
      .describe('Primary external reference key for deduplication and UI deep-linking.'),
  }),
  get_work_context: z.strictObject(work),
  list_active_works: z.strictObject({}),
  update_work_notes: z.strictObject({
    ...key,
    ...work,
    note_version: z.int().nonnegative().describe('Current note_version for your agent row (0 on first write).'),
    summary: str.describe(
      'Full replacement summary of progress, next deliverable, milestones, owner, dependencies, and next check date.',
    ),
    latest_artifact_refs: z.array(z.json()).describe('Array of latest artifact references (empty array if none).'),
  }),
  create_cue: z.strictObject({
    ...cue,
    parent_cue_id: str.optional().describe('Optional previous cue_id in the same work to chain follow-up decisions.'),
  }),
  revise_cue: z.strictObject({
    ...cue,
    cue_id: str.describe('Open cue_id to revise.'),
    revision: z.int().positive().describe('Current revision number of the open cue.'),
  }),
  list_pending_decisions: z.strictObject({}),
  ack_decision: z.strictObject({
    ...key,
    ...version,
    decision_id: str.describe('Active pending_pickup decision_id from list_pending_decisions.'),
    ack_summary: fact.describe('Restatement of what you will do and what you will NOT touch before executing.'),
  }),
  report_execution: z.strictObject({
    ...execution,
    status: z
      .enum(['applied_in_place', 'prepared_safe_artifact', 'unapplied', 'unknown', 'failed'])
      .describe(
        'Honest terminal outcome. Use applied_in_place only after verifying target write; prepared_safe_artifact for drafts/patches; unapplied if stopped safely; unknown if external effect is uncertain.',
      ),
    checked_target_version: ver
      .optional()
      .describe('Required for applied_in_place: target version re-verified immediately before writing.'),
    checked_confirmed_state_version: z
      .int()
      .optional()
      .describe('Required for applied_in_place: work confirmed_state_version matching the decision.'),
  }),
  reconcile_execution: z.strictObject({
    ...execution,
    resolution: z
      .enum(['retry', 'applied_in_place', 'prepared_safe_artifact', 'unapplied', 'failed'])
      .describe('Reconciled outcome after inspecting external state. Use retry only when confirmed_no_effect is true.'),
    confirmed_no_effect: z
      .boolean()
      .optional()
      .describe('Must be true when resolution is "retry", confirming no external side effect occurred.'),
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
