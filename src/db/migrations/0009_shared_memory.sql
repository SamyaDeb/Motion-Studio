CREATE TABLE memory_settings (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  enabled boolean NOT NULL,
  agreed_at timestamptz NOT NULL DEFAULT now(),
  space_generation integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE memory_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text varchar(300) NOT NULL,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  generation integer NOT NULL DEFAULT 1,
  status varchar(16) NOT NULL DEFAULT 'saving',
  problem varchar(16),
  source_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_memory_preferences_status CHECK (status IN ('saving', 'learning', 'learned', 'failed')),
  CONSTRAINT chk_memory_preferences_learned CHECK (status <> 'learned' OR source_id IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_memory_preferences_text ON memory_preferences(user_id, lower(text));
--> statement-breakpoint
CREATE TABLE memory_removals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  space text NOT NULL,
  external_id text,
  confirmed_saved boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE film_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  text varchar(300) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX uq_film_decisions_text ON film_decisions(project_id, lower(text));
--> statement-breakpoint
ALTER TABLE agent_runs ADD COLUMN recalled jsonb NOT NULL DEFAULT '[]'::jsonb;
