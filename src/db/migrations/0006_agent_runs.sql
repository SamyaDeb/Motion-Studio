CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  request_id varchar(64) NOT NULL,
  prompt text NOT NULL,
  state varchar(24) NOT NULL DEFAULT 'queued',
  memory_enabled boolean NOT NULL DEFAULT false,
  memory_status varchar(16) NOT NULL DEFAULT 'pending',
  base_version_id uuid NOT NULL,
  base_revision varchar(64) NOT NULL,
  result_version_id uuid,
  error_code varchar(32),
  rollback varchar(24),
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT chk_agent_runs_state CHECK (state IN ('queued', 'running', 'awaiting_approval', 'validating', 'succeeded', 'failed', 'cancelled', 'interrupted')),
  CONSTRAINT chk_agent_runs_success CHECK (state <> 'succeeded' OR result_version_id IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_agent_runs_request ON agent_runs(workspace_id, request_id);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_agent_runs_active_per_project ON agent_runs(project_id)
WHERE state IN ('queued', 'running', 'awaiting_approval', 'validating');
--> statement-breakpoint
CREATE INDEX idx_agent_runs_recent ON agent_runs(workspace_id, user_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE agent_run_events (
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  at timestamptz NOT NULL,
  body jsonb NOT NULL,
  CONSTRAINT pk_agent_run_events PRIMARY KEY (run_id, seq)
);
