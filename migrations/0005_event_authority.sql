-- Legacy subscriptions lack a verifiable grant and must be renewed.
ALTER TABLE event_subscriptions ADD COLUMN credential_id TEXT;
ALTER TABLE event_subscriptions ADD COLUMN identity_id TEXT;
ALTER TABLE event_subscriptions ADD COLUMN generation TEXT;
ALTER TABLE event_outbox ADD COLUMN generation TEXT;
UPDATE event_subscriptions SET status='stopped' WHERE generation IS NULL;
UPDATE event_outbox SET status='skipped' WHERE status='pending' AND generation IS NULL;

-- Expand only the original full P0-B client ceiling. Token and grant scopes stay unchanged.
UPDATE agent_clients SET scopes=json_insert(scopes,'$[#]','events')
WHERE auth_type='oauth' AND status='active' AND json_array_length(scopes)=10
AND (SELECT count(DISTINCT value) FROM json_each(scopes) WHERE value IN
 ('ensure_work','get_work_context','list_active_works','update_work_notes','create_cue','revise_cue',
 'list_pending_decisions','ack_decision','report_execution','reconcile_execution'))=10;

-- Last untrusted hostname observed during bootstrap. Never used as configuration.
CREATE TABLE event_host_observation (
  agent_id TEXT PRIMARY KEY REFERENCES agent_clients(agent_id),
  hostname TEXT NOT NULL,
  observed_at INTEGER NOT NULL
);
