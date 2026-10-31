ALTER TABLE "debit_note_lines" ALTER COLUMN "return_line_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ALTER COLUMN "po_line_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ALTER COLUMN "item_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ALTER COLUMN "uom" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "source_quote_id" uuid;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "source_ref" text;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD COLUMN "source_reason" text;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD COLUMN "kind" text DEFAULT 'goods' NOT NULL;--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "charges_left_out_reason" text;--> statement-breakpoint
ALTER TABLE "debit_notes" ADD COLUMN "charges_left_out_amount" numeric(18, 2);--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_source_quote_fk" FOREIGN KEY ("tenant_id","source_quote_id") REFERENCES "public"."quotes"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_source_reason" CHECK ("purchase_orders"."source_reason" is null or "purchase_orders"."source_reason" in ('debit_note', 'order_increase'));--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_old_quote" CHECK ("purchase_orders"."source" <> 'old_quote' or ("purchase_orders"."source_quote_id" is not null and "purchase_orders"."source_ref" is not null));--> statement-breakpoint
ALTER TABLE "debit_note_lines" ADD CONSTRAINT "debit_note_lines_kind" CHECK (("debit_note_lines"."kind" = 'goods' and "debit_note_lines"."return_line_id" is not null and "debit_note_lines"."po_line_id" is not null and "debit_note_lines"."item_id" is not null and "debit_note_lines"."uom" is not null)
    or ("debit_note_lines"."kind" = 'charges' and "debit_note_lines"."return_line_id" is null and "debit_note_lines"."po_line_id" is null and "debit_note_lines"."item_id" is null and "debit_note_lines"."description" is not null));