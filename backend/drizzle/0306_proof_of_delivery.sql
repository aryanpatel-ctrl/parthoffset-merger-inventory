-- Proof of delivery and the invoice reference (owner 2026-12-21, plan.txt steps 37-38). A dispatch keeps the invoice
-- made for it in the accounts software (its number and date, typed: no invoice is made here) and, once the customer has
-- it, its delivery: when, who received it, a note, and per line the pieces that came damaged or short (missing). The
-- dispatch stays Dispatched (its stock went once, on dispatch); delivered_at says it arrived. Short pieces count as
-- still to dispatch on their order when short_owed (setting dispatch.short_delivery_owed at the time); damaged ones
-- are the customer's until they come back on a Customer Return. The signed challan is a file of the dispatch.
ALTER TABLE "dispatches" ADD COLUMN "invoice_no" text;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "invoice_date" date;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "delivered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "received_by" text;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "delivery_note" text;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "delivery_confirmed_by" uuid;--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "delivery_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_invoice_no" CHECK ("invoice_no" is null or length("invoice_no") between 1 and 60);--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_invoice_date_with_no" CHECK ("invoice_date" is null or "invoice_no" is not null);--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_received_by" CHECK ("received_by" is null or length("received_by") between 1 and 120);--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_delivery_note" CHECK ("delivery_note" is null or length("delivery_note") <= 2000);--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_delivered_when_dispatched" CHECK ("delivered_at" is null or ("dispatched_at" is not null and "received_by" is not null and "delivery_confirmed_at" is not null));--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD COLUMN "damaged_qty" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD COLUMN "short_qty" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD COLUMN "short_owed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "dispatch_lines" ADD CONSTRAINT "dispatch_lines_delivery_figures" CHECK ("damaged_qty" >= 0 and "short_qty" >= 0 and "damaged_qty" + "short_qty" <= "quantity");
