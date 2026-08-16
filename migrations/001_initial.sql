CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status = 'approved'),
  summary TEXT NOT NULL,
  rationale TEXT NOT NULL,
  canonical_owners_json TEXT NOT NULL,
  related_docs_json TEXT NOT NULL,
  constraints_json TEXT NOT NULL,
  implementation_impact TEXT NOT NULL,
  supersedes_decision_id TEXT,
  approved_at TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  decision_payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (supersedes_decision_id) REFERENCES decisions(id)
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('canonical-doc-update')),
  status TEXT NOT NULL CHECK (
    status IN (
      'queued', 'preparing', 'running', 'validating', 'committing', 'pushing',
      'completed', 'action-required', 'failed', 'cancelled'
    )
  ),
  current_attempt INTEGER NOT NULL DEFAULT 0 CHECK (current_attempt >= 0),
  stale_retry_count INTEGER NOT NULL DEFAULT 0 CHECK (stale_retry_count >= 0),
  stale_retry_limit INTEGER NOT NULL DEFAULT 2 CHECK (stale_retry_limit >= 0),
  base_sha TEXT,
  final_commit_sha TEXT,
  lease_owner TEXT,
  lease_expires_at TEXT,
  heartbeat_at TEXT,
  error_code TEXT,
  error_message TEXT,
  action_required_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  FOREIGN KEY (decision_id) REFERENCES decisions(id) ON DELETE RESTRICT
);

CREATE INDEX tasks_queue_idx ON tasks(status, created_at);
CREATE INDEX tasks_lease_idx ON tasks(lease_expires_at);

CREATE TABLE task_attempts (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  status TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  base_sha TEXT,
  branch_name TEXT,
  worktree_path TEXT,
  codex_thread_id TEXT,
  codex_result_json TEXT,
  validation_result_json TEXT,
  commit_sha TEXT,
  error_code TEXT,
  error_message TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE (task_id, attempt_number),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX task_attempts_task_idx ON task_attempts(task_id, attempt_number);

CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  attempt_id TEXT,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
  FOREIGN KEY (attempt_id) REFERENCES task_attempts(id) ON DELETE SET NULL
);

CREATE INDEX task_events_task_idx ON task_events(task_id, id);

CREATE TABLE worker_leases (
  lease_name TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  heartbeat_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
