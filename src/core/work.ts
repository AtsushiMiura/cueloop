import { id, json, requireThat as check, type Tx, type Row } from '../db/index.ts';
export async function ensure(t: Tx, x: Row) {
  const e = x.external_ref;
  check(x.dedup_key || e, 'MISSING_WORK_KEY');
  const rows = await t.all(
    'SELECT * FROM works WHERE owner_user_id=? AND (dedup_key=? OR (provider=? AND external_id=?))',
    t.owner,
    x.dedup_key ?? null,
    e?.provider ?? null,
    e?.id ?? null,
  );
  const w = rows[0];
  if (w) {
    check(
      rows.length === 1 &&
        (!x.dedup_key || w.dedup_key === x.dedup_key) &&
        (!e || (w.provider === e.provider && w.external_id === e.id)),
      'WORK_KEY_CONFLICT',
    );
    return { work_id: w.work_id, confirmed_state_version: w.confirmed_state_version };
  }
  const work_id = id();
  t.insert('works', {
    work_id,
    owner_user_id: t.owner,
    title: x.title,
    dedup_key: x.dedup_key ?? null,
    provider: e?.provider ?? null,
    external_id: e?.id ?? null,
    external_ref: json(e ?? null),
    confirmed_state: json({ suppression: { state: 'active' }, standing_constraints: [] }),
  });
  return { work_id, confirmed_state_version: 0 };
}
export async function notes(t: Tx, x: Row) {
  const args = [x.work_id, t.a.agent];
  const old = await t.one(
    'SELECT note_version FROM work_agent_notes WHERE work_id=? AND agent_id=?',
    ...args,
  );
  check((old?.note_version ?? 0) === x.note_version, 'STALE_NOTE');
  const note_version = x.note_version + 1;
  if (old)
    t.write(
      'UPDATE work_agent_notes SET summary=?,latest_artifact_refs=?,updated_at=?,note_version=? WHERE work_id=? AND agent_id=?',
      x.summary,
      json(x.latest_artifact_refs),
      t.now,
      note_version,
      ...args,
    );
  else
    t.insert('work_agent_notes', {
      work_id: x.work_id,
      agent_id: t.a.agent,
      summary: x.summary,
      latest_artifact_refs: json(x.latest_artifact_refs),
      updated_at: t.now,
      note_version,
    });
  return { note_version };
}
