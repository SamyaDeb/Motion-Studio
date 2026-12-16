ALTER TABLE agent_runs ADD COLUMN route varchar(16);
--> statement-breakpoint
ALTER TABLE agent_runs ADD COLUMN guides jsonb NOT NULL DEFAULT '[]'::jsonb;
