-- Owner 2026-11-21: a shipping label keeps its client's and product's names as printed, and now their ids, so it is
-- found again by its records (renamed or not), never by matching names
ALTER TABLE "shipping_labels" ADD COLUMN "client_id" uuid;--> statement-breakpoint
ALTER TABLE "shipping_labels" ADD COLUMN "product_id" uuid;--> statement-breakpoint
UPDATE "shipping_labels" l SET "client_id" = c.id FROM "clients" c WHERE c.tenant_id = l.tenant_id AND lower(trim(c.name)) = lower(trim(l.company_name));--> statement-breakpoint
UPDATE "shipping_labels" l SET "product_id" = p.id FROM "products" p WHERE p.tenant_id = l.tenant_id AND lower(trim(p.name)) = lower(trim(l.product_name))
  AND (l.client_id IS NULL OR p.client_id = l.client_id);
