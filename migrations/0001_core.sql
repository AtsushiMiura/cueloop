CREATE TABLE users (
  user_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  created_at INTEGER DEFAULT(unixepoch()),
  seq INTEGER NOT NULL DEFAULT 0,
  attempt TEXT
);

CREATE TABLE agent_clients (
  agent_id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users,
  name TEXT,
  auth_type TEXT DEFAULT 'pat',
  scopes TEXT NOT NULL CHECK(json_valid(scopes)),
  status TEXT DEFAULT 'active',
  created_at INTEGER DEFAULT(unixepoch()),
  UNIQUE(owner_user_id,agent_id)
);

CREATE TABLE agent_tokens (
  token_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  token_prefix TEXT,
  token_hash TEXT UNIQUE NOT NULL,
  status TEXT DEFAULT 'active',
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER DEFAULT(unixepoch()),
  FOREIGN KEY(owner_user_id,agent_id) REFERENCES agent_clients(owner_user_id,agent_id)
);

CREATE TABLE works (
  work_id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES users,
  title TEXT NOT NULL,
  dedup_key TEXT,
  provider TEXT,
  external_id TEXT,
  external_ref TEXT,
  confirmed_state_version INTEGER NOT NULL DEFAULT 0,
  confirmed_state TEXT NOT NULL CHECK(json_valid(confirmed_state)),
  CHECK(dedup_key IS NOT NULL OR (provider IS NOT NULL AND external_id IS NOT NULL)),
  UNIQUE(owner_user_id,dedup_key),
  UNIQUE(owner_user_id,provider,external_id)
);

CREATE TABLE work_agent_notes (
  work_id TEXT REFERENCES works,
  agent_id TEXT REFERENCES agent_clients,
  note_version INTEGER NOT NULL,
  summary TEXT NOT NULL,
  latest_artifact_refs TEXT,
  updated_at INTEGER,
  PRIMARY KEY(work_id,agent_id)
);

CREATE TABLE cues (
  cue_id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works,
  revision INTEGER NOT NULL CHECK(revision>0),
  status TEXT NOT NULL CHECK(status IN ('pending','deferred_to_pc','decided','superseded','cancelled','resolved_elsewhere')),
  parent_cue_id TEXT REFERENCES cues,
  agent_id TEXT NOT NULL REFERENCES agent_clients
);

CREATE UNIQUE INDEX one_open ON cues(work_id) WHERE status IN ('pending','deferred_to_pc');

CREATE TABLE cue_revisions (
  cue_id TEXT REFERENCES cues,
  revision INTEGER NOT NULL,
  confirmed_state_version INTEGER NOT NULL,
  body TEXT NOT NULL CHECK(json_valid(body)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(cue_id,revision)
);

CREATE TABLE decisions (
  decision_id TEXT PRIMARY KEY,
  work_id TEXT NOT NULL REFERENCES works,
  cue_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES users,
  decided_at INTEGER NOT NULL,
  action_type TEXT NOT NULL,
  scope TEXT NOT NULL,
  body TEXT NOT NULL,
  before_state TEXT NOT NULL,
  effective_confirmed_state_version INTEGER NOT NULL,
  validity TEXT DEFAULT 'active' CHECK(validity IN ('active','revoked')),
  delivery_status TEXT NOT NULL CHECK(delivery_status IN ('not_required','pending_pickup','leased','needs_reconciliation','completed','failed')),
  target_agent_id TEXT REFERENCES agent_clients,
  claimed_by TEXT REFERENCES agent_clients,
  lease_expires_at INTEGER,
  active_execution_id TEXT,
  FOREIGN KEY(cue_id,revision) REFERENCES cue_revisions
);

CREATE INDEX pickup ON decisions(actor_user_id,delivery_status,lease_expires_at);

CREATE UNIQUE INDEX active_answer ON decisions(cue_id) WHERE validity='active' AND delivery_status!='not_required';

CREATE TABLE executions (
  execution_id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL REFERENCES decisions,
  agent_id TEXT NOT NULL REFERENCES agent_clients,
  ack_summary TEXT NOT NULL,
  checked_confirmed_state_version INTEGER NOT NULL,
  checked_target_version TEXT,
  status TEXT NOT NULL CHECK(status IN ('leased','running','applied_in_place','prepared_safe_artifact','unapplied','failed','unknown')),
  evidence TEXT,
  reconciliation TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE idempotency_receipts (
  owner_user_id TEXT REFERENCES users,
  actor_id TEXT,
  operation TEXT,
  idempotency_key TEXT,
  request_hash TEXT NOT NULL,
  result_ref TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(owner_user_id,actor_id,operation,idempotency_key)
);
