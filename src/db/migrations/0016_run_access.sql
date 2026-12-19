ALTER TABLE agent_runs ADD COLUMN access varchar(8) NOT NULL DEFAULT 'safe';
--> statement-breakpoint
ALTER TABLE agent_runs ADD CONSTRAINT chk_agent_runs_access CHECK (access IN ('safe', 'full'));
