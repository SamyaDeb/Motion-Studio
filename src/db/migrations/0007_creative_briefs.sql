CREATE TABLE project_briefs (
  project_id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  draft jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_project_briefs_revision CHECK (revision > 0)
);
--> statement-breakpoint
CREATE TABLE project_brief_versions (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  brief jsonb NOT NULL,
  approved_by uuid NOT NULL,
  approved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pk_project_brief_versions PRIMARY KEY (project_id, revision)
);
--> statement-breakpoint
CREATE TABLE brief_analyses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  input_id varchar(64) NOT NULL,
  kind varchar(16) NOT NULL,
  asset_id uuid,
  version_id uuid,
  url text,
  status varchar(16) NOT NULL DEFAULT 'processing',
  error_code varchar(32),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  CONSTRAINT chk_brief_analyses_kind CHECK (
    (kind = 'reference' AND asset_id IS NOT NULL AND version_id IS NOT NULL) OR (kind = 'website' AND url IS NOT NULL)),
  CONSTRAINT chk_brief_analyses_status CHECK (status IN ('processing', 'ready', 'failed', 'cancelled')),
  CONSTRAINT chk_brief_analyses_ready CHECK (status <> 'ready' OR result IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX idx_brief_analyses_project ON brief_analyses(project_id, created_at DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_brief_analyses_active_input ON brief_analyses(project_id, input_id) WHERE status = 'processing';
--> statement-breakpoint
CREATE UNIQUE INDEX uq_brief_analyses_one_website ON brief_analyses(workspace_id) WHERE status = 'processing' AND kind = 'website';
--> statement-breakpoint
ALTER TABLE agent_runs ADD COLUMN brief_revision integer;
--> statement-breakpoint
ALTER TABLE agent_runs ADD CONSTRAINT fk_agent_runs_brief FOREIGN KEY (project_id, brief_revision)
  REFERENCES project_brief_versions(project_id, revision) ON DELETE CASCADE;
