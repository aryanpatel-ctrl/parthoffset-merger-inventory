-- Rev3 §01 step 05 (owner 2026-12-24, baby step 3): an approved ArtWork is locked for production by the prepress lead,
-- who checks the approval evidence; the Job Sheet completes and the job goes to production only on a locked one
-- (setting artwork.lock_required, on). A new approval, a revert or an SOB change takes the lock off.
ALTER TABLE "artworks" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "locked_by" uuid;--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "lock_evidence" text;--> statement-breakpoint
ALTER TABLE "artworks" ADD COLUMN "lock_note" text;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_locked_by_fk" FOREIGN KEY ("tenant_id", "locked_by") REFERENCES "users"("tenant_id", "id");--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_lock_only_locked" CHECK ("locked_at" is not null or ("locked_by" is null and "lock_evidence" is null and "lock_note" is null));--> statement-breakpoint
-- The cut-over: every ArtWork approved now is locked as it stands (no one locked it: locked_by stays empty), so no
-- open Job Sheet or job waits for a lock it never had
UPDATE "artworks" a SET "locked_at" = coalesce(a."approved_at", now()), "lock_note" = 'Locked at the cut-over: approved before Lock was added'
FROM "documents" d WHERE d."id" = a."id" AND d."status" = 'approved';
