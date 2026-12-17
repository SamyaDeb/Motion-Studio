-- A reference video can be a link. The check downloads it, reads it and keeps only frames and findings.
ALTER TABLE brief_analyses ADD COLUMN part jsonb;
--> statement-breakpoint
ALTER TABLE brief_analyses DROP CONSTRAINT chk_brief_analyses_kind;
--> statement-breakpoint
ALTER TABLE brief_analyses ADD CONSTRAINT chk_brief_analyses_kind CHECK (
  (kind = 'reference' AND ((asset_id IS NOT NULL AND version_id IS NOT NULL) OR url IS NOT NULL)) OR (kind = 'website' AND url IS NOT NULL));
