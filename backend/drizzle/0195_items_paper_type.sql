-- A paper item's Paper Type is a real link (audit 2026-11-23, SCHEMA-14): items.paper_type_id with its foreign key to
-- Master › Paper Type and an index, in place of the id kept in its attributes (0170, 0171), which three joins cast to
-- a uuid with no key behind it. Filled from the attributes, which then stop holding it. Paper only.
ALTER TABLE "items" ADD COLUMN "paper_type_id" uuid;
--> statement-breakpoint
UPDATE "items" i SET "paper_type_id" = pt.id FROM "paper_types" pt
  WHERE i.item_type = 'paper' AND pt.tenant_id = i.tenant_id AND pt.id::text = i.attributes ->> 'paperTypeId';
--> statement-breakpoint
UPDATE "items" SET "attributes" = "attributes" - 'paperTypeId' WHERE "attributes" ? 'paperTypeId';
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_paper_type_fk" FOREIGN KEY ("tenant_id","paper_type_id") REFERENCES "public"."paper_types"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_paper_type_paper_only" CHECK ("item_type" = 'paper' or "paper_type_id" is null);
--> statement-breakpoint
CREATE INDEX "items_paper_type" ON "items" USING btree ("tenant_id","paper_type_id") WHERE "item_type" = 'paper';
