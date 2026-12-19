ALTER TABLE agent_runs ADD COLUMN agent varchar(16) NOT NULL DEFAULT 'codex';
--> statement-breakpoint
ALTER TABLE agent_runs ADD CONSTRAINT chk_agent_runs_agent CHECK (agent IN ('codex', 'claude'));
