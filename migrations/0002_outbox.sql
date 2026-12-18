CREATE TABLE event_subscriptions (
  subscription_id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  event_name TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  callback_url TEXT NOT NULL,
  signing_secret_enc TEXT NOT NULL,
  next_signing_secret_enc TEXT,
  key_version INTEGER DEFAULT 1,
  refresh_before INTEGER NOT NULL,
  verified_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  FOREIGN KEY(owner_user_id,agent_id) REFERENCES agent_clients(owner_user_id,agent_id)
);

CREATE TABLE event_outbox (
  event_id TEXT,
  subscription_id TEXT REFERENCES event_subscriptions,
  decision_id TEXT NOT NULL REFERENCES decisions,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  attempt_count INTEGER DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_http_status INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(event_id,subscription_id)
);

CREATE INDEX due ON event_outbox(status,next_attempt_at);
