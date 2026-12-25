-- Rev3 §01 repeat order (owner 2026-12-24, baby step 10): a repeat order's ArtWork confirms the design approved and
-- locked before (the same design number) when nothing the design depends on changed: that version is copied, approved
-- and locked as the repeat of the earlier ArtWork, kept here. A new approval, a revert or an SOB change clears it.
ALTER TABLE "artworks" ADD COLUMN "repeat_of_id" uuid;--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_repeat_of_fk" FOREIGN KEY ("tenant_id", "repeat_of_id") REFERENCES "artworks"("tenant_id", "id");--> statement-breakpoint
ALTER TABLE "artworks" ADD CONSTRAINT "artworks_repeat_not_self" CHECK ("repeat_of_id" is null or "repeat_of_id" <> "id");
