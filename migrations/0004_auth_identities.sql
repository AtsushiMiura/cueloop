CREATE TABLE auth_identities (
  identity_id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(user_id),
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  UNIQUE(issuer,subject)
);

CREATE INDEX identities_by_user ON auth_identities(user_id);
ALTER TABLE agent_clients ADD COLUMN last_pull_at INTEGER;
CREATE INDEX lease_due ON decisions(lease_expires_at,actor_user_id) WHERE delivery_status='leased';
