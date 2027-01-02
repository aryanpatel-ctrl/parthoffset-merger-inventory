-- Whose reusable waste a Make Ready may use (owner 2027-01-01): each process says it, its own job's only, another job of
-- the same product, or any job on the same sheet and board; and a customer may allow none of it between jobs
ALTER TABLE "operation_types" ADD COLUMN "reusable_scope" text DEFAULT 'any' NOT NULL;
--> statement-breakpoint
ALTER TABLE "operation_types" ADD CONSTRAINT "operation_types_reusable_scope" CHECK ("operation_types"."reusable_scope" in ('job', 'product', 'any'));
--> statement-breakpoint
-- Set to the print: another product's sheet does not help there
UPDATE "operation_types" SET "reusable_scope" = 'product' WHERE "code" IN ('die_cut', 'die_cut_emboss', 'emboss', 'foil');
--> statement-breakpoint
-- A company made later starts the same way
CREATE OR REPLACE FUNCTION "operation_type_reusable_default"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."is_builtin" AND NEW."code" IN ('die_cut', 'die_cut_emboss', 'pasting') THEN NEW."make_ready_reusable" := true; END IF;
  IF NEW."is_builtin" AND NEW."code" IN ('die_cut', 'die_cut_emboss', 'emboss', 'foil') THEN NEW."reusable_scope" := 'product'; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "waste_own_job_only" boolean DEFAULT false NOT NULL;
