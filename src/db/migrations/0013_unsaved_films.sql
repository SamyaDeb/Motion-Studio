ALTER TABLE agent_runs DROP CONSTRAINT chk_agent_runs_state;
--> statement-breakpoint
ALTER TABLE agent_runs ADD CONSTRAINT chk_agent_runs_state CHECK (state IN ('queued', 'running', 'awaiting_approval', 'validating', 'unsaved', 'succeeded', 'failed', 'cancelled', 'interrupted'));
--> statement-breakpoint
CREATE TABLE agent_run_films (
  run_id uuid PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
  args text NOT NULL,
  summary text,
  files jsonb NOT NULL,
  file_count integer NOT NULL,
  on_version_id uuid NOT NULL,
  on_revision varchar(64) NOT NULL,
  saved_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
