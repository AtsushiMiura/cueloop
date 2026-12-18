CREATE TABLE assessments (
  assessment_id TEXT PRIMARY KEY,
  cue_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  provider TEXT NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  answers TEXT,
  usage TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(cue_id,revision) REFERENCES cue_revisions,
  UNIQUE(cue_id,revision,provider,model_id,prompt_version)
);
