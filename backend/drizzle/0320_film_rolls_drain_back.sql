-- The owner's master-table PDF, the rest of it (2026-12-24 baby step 9):
-- * Film is bought in roll widths: each film row keeps its stocked widths (mm); a job takes the narrowest at least
--   10 mm wider than its printing sheet's feeding side, and its film is that roll's width × the sheet's length. Seeded
--   with the PDF's own widths (530, 635, 740 mm) for the owner to set to the factory's stock
-- * A coating's expected drain recovery: the part of its dead-load drained back to the store at the job's end (the
--   PDF's figures: Gloss UV 80%, Matte UV 70%, Aqueous Gloss 75%, Aqueous Matte 65%, drip-off primer 0%, topcoat 80%)
ALTER TABLE "lamination_film_standards" ADD COLUMN "roll_widths_mm" integer[] DEFAULT '{}'::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "lamination_film_standards" ADD CONSTRAINT "lamination_film_standards_roll_widths" CHECK (cardinality("roll_widths_mm") <= 20 AND 50 <= ALL("roll_widths_mm") AND 3000 >= ALL("roll_widths_mm"));--> statement-breakpoint
ALTER TABLE "coating_standards" ADD COLUMN "drain_recovery_pct" numeric(5, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "coating_standards" ADD CONSTRAINT "coating_standards_drain_recovery" CHECK ("drain_recovery_pct" >= 0 AND "drain_recovery_pct" <= 100);--> statement-breakpoint
UPDATE "lamination_film_standards" SET "roll_widths_mm" = '{530,635,740}'::integer[] WHERE cardinality("roll_widths_mm") = 0;--> statement-breakpoint
UPDATE "coating_standards" SET "drain_recovery_pct" = CASE lower("name")
  WHEN 'full gloss uv coating' THEN 80 WHEN 'full matte uv coating' THEN 70 WHEN 'aqueous coating (gloss)' THEN 75
  WHEN 'aqueous coating (matte)' THEN 65 WHEN 'uv drip-off - matte primer' THEN 0 WHEN 'uv drip-off - gloss topcoat' THEN 80 END
WHERE lower("name") IN ('full gloss uv coating', 'full matte uv coating', 'aqueous coating (gloss)', 'aqueous coating (matte)', 'uv drip-off - matte primer', 'uv drip-off - gloss topcoat');
