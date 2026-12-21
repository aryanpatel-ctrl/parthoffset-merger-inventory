-- Pack IDs and pack holds (owner 2026-12-13, the workflow PDF: "Pack IDs recorded at packing; held packs stay blocked;
-- dispatch allocates only released quantity"). A Production Receipt's pieces recorded as packs (its number / 001 …), each
-- of its line (order, product, batch); a pack held moves its pieces from usable to blocked finished goods (dispatch can't
-- take them) and back when released, each a posting on the receipt
CREATE TABLE "fg_packs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"card_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"batch" text NOT NULL,
	"pack_no" integer NOT NULL,
	"code" text NOT NULL,
	"quantity" numeric(14, 3) NOT NULL,
	"held" boolean DEFAULT false NOT NULL,
	"hold_reason" text,
	"held_at" timestamp with time zone,
	"held_by" uuid,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"holds" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fg_packs_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "fg_packs_code" UNIQUE("tenant_id","code"),
	CONSTRAINT "fg_packs_no" UNIQUE("receipt_id","line_no","pack_no"),
	CONSTRAINT "fg_packs_qty" CHECK ("quantity" > 0 and "pack_no" > 0 and "holds" >= 0),
	CONSTRAINT "fg_packs_hold" CHECK (("held" and "hold_reason" is not null) or not "held")
);
--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_receipt_fk" FOREIGN KEY ("tenant_id","receipt_id") REFERENCES "public"."production_receipts"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_card_fk" FOREIGN KEY ("tenant_id","card_id") REFERENCES "public"."job_cards"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_order_fk" FOREIGN KEY ("tenant_id","order_id") REFERENCES "public"."orders_received"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_item_fk" FOREIGN KEY ("tenant_id","item_id") REFERENCES "public"."items"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_held_by_fk" FOREIGN KEY ("tenant_id","held_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fg_packs" ADD CONSTRAINT "fg_packs_released_by_fk" FOREIGN KEY ("tenant_id","released_by") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fg_packs_company_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","company_id");--> statement-breakpoint
CREATE INDEX "fg_packs_plant_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "fg_packs_receipt_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","receipt_id");--> statement-breakpoint
CREATE INDEX "fg_packs_card_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","card_id");--> statement-breakpoint
CREATE INDEX "fg_packs_order_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","order_id");--> statement-breakpoint
CREATE INDEX "fg_packs_item_id_fk_idx" ON "fg_packs" USING btree ("tenant_id","item_id");--> statement-breakpoint
CREATE INDEX "fg_packs_held_by_fk_idx" ON "fg_packs" USING btree ("tenant_id","held_by");--> statement-breakpoint
CREATE INDEX "fg_packs_released_by_fk_idx" ON "fg_packs" USING btree ("tenant_id","released_by");--> statement-breakpoint
CREATE TRIGGER "fg_packs_updated_at" BEFORE UPDATE ON "fg_packs" FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
ALTER TABLE "fg_packs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "fg_packs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "fg_packs" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
