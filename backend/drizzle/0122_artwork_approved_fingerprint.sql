-- The approved design's fingerprint (owner 2026-11-09, the ERP check): the version approved, the SHA-256 of each stored
-- file in it and its Drive links as they were, so a design changed or removed after approval is caught before production
ALTER TABLE "artworks" ADD COLUMN "approved_version_id" uuid;--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "approved_files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "approved_links" text[] DEFAULT '{}'::text[] NOT NULL;
