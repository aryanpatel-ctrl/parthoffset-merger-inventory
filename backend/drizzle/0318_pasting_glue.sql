-- Pasting glue (owner's master-table PDF, 2026-12-24 baby step 7): a pasting option's glue, as so many side seams
-- (Side 1; a crash-lock's two bottom tracks about 1.2; Side + Bottom about 2.2, the PDF's crash-lock), and its glue item.
-- Worked out on the Job Sheet from each SOB's height: (height + flap) mm × bead mm × g/m² × cartons ÷ 10⁹ × the factor.
-- Floor bulk: shown for the job, the floor is topped up from its min/max; never asked on the job's MR
ALTER TABLE "process_options" ADD COLUMN "glue_factor" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "process_options" ADD COLUMN "glue_item_id" uuid;--> statement-breakpoint
ALTER TABLE "process_options" ADD CONSTRAINT "process_options_glue_only_pasting" CHECK (("glue_factor" IS NULL AND "glue_item_id" IS NULL) OR ("kind" = 'pesting' AND ("glue_factor" IS NULL OR ("glue_factor" >= 0 AND "glue_factor" <= 10))));--> statement-breakpoint
ALTER TABLE "process_options" ADD CONSTRAINT "process_options_glue_item_fk" FOREIGN KEY ("tenant_id", "glue_item_id") REFERENCES "items" ("tenant_id", "id");--> statement-breakpoint
-- The PDF's figures for the patterns it names; Four Corner, Pocket Type and any other stay unset for the owner
UPDATE "process_options" SET "glue_factor" = CASE lower("name") WHEN 'side' THEN 1 WHEN 'bottom' THEN 1.2 WHEN 'side+bottom' THEN 2.2 END
WHERE "kind" = 'pesting' AND lower("name") IN ('side', 'bottom', 'side+bottom');--> statement-breakpoint
-- Their glue item: the tenant's one active item called Pasting Glue, where there is exactly one
UPDATE "process_options" po SET "glue_item_id" = g.id
FROM (SELECT tenant_id, min(id::text)::uuid AS id FROM "items" WHERE lower(name) = 'pasting glue' AND status = 1 GROUP BY tenant_id HAVING count(*) = 1) g
WHERE po.tenant_id = g.tenant_id AND po.kind = 'pesting' AND po.glue_factor IS NOT NULL;
