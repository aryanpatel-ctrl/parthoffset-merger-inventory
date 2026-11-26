-- Owner 2026-11-22: the master pages (Het's) ask why a record is deactivated, each master its own reasons; they were a
-- list in the dialog. They are Reasons master entries (kind record_cancel) for each company that keeps its own reasons
-- (one without any gets them as its starting list), and "Other" (a note) is offered on the masters too.
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note", "applies_to")
  SELECT t.tenant_id, 'record_cancel', v.code, v.label, false, v.docs FROM (SELECT DISTINCT tenant_id FROM "reasons" WHERE kind = 'record_cancel') t
  CROSS JOIN (VALUES
  ('LEFT_THE_COMPANY', 'Left the company', ARRAY['user']::text[]),
  ('ROLE_CHANGED', 'Role changed', ARRAY['user']::text[]),
  ('ON_LEAVE', 'On leave', ARRAY['user']::text[]),
  ('ACCOUNT_NOT_NEEDED', 'Account no longer needed', ARRAY['user']::text[]),
  ('NO_LONGER_USED', 'No longer used', ARRAY['inkAndChemical', 'category', 'paperType', 'department', 'designation']::text[]),
  ('REPLACED_MATERIAL', 'Replaced by another material', ARRAY['inkAndChemical']::text[]),
  ('CREATED_BY_MISTAKE', 'Created by mistake', ARRAY['inkAndChemical', 'paper', 'category', 'paperType', 'machine', 'product', 'client', 'vendor', 'supplier', 'department', 'designation']::text[]),
  ('NO_LONGER_BOUGHT', 'No longer bought', ARRAY['paper']::text[]),
  ('REPLACED_PAPER', 'Replaced by another paper', ARRAY['paper']::text[]),
  ('REPLACED_CATEGORY', 'Replaced by another category', ARRAY['category']::text[]),
  ('REPLACED_PAPER_TYPE', 'Replaced by another paper type', ARRAY['paperType']::text[]),
  ('SOLD_OR_SCRAPPED', 'Sold or scrapped', ARRAY['machine']::text[]),
  ('OUT_OF_SERVICE', 'Out of service', ARRAY['machine']::text[]),
  ('NO_LONGER_MADE', 'No longer made', ARRAY['product']::text[]),
  ('REPLACED_PRODUCT', 'Replaced by another product', ARRAY['product']::text[]),
  ('NO_LONGER_OUR_CLIENT', 'No longer our client', ARRAY['client']::text[]),
  ('MERGED_CLIENT', 'Merged with another client', ARRAY['client']::text[]),
  ('NO_LONGER_WORKS', 'No longer works with us', ARRAY['vendor']::text[]),
  ('MERGED_VENDOR', 'Merged with another vendor', ARRAY['vendor']::text[]),
  ('NO_LONGER_SUPPLIES', 'No longer supplies us', ARRAY['supplier']::text[]),
  ('MERGED_SUPPLIER', 'Merged with another supplier', ARRAY['supplier']::text[]),
  ('REPLACED_DEPARTMENT', 'Replaced by another department', ARRAY['department']::text[]),
  ('REPLACED_DESIGNATION', 'Replaced by another designation', ARRAY['designation']::text[])
  ) AS v(code, label, docs)
  WHERE NOT EXISTS (SELECT 1 FROM "reasons" r WHERE r.tenant_id = t.tenant_id AND r.kind = 'record_cancel' AND upper(r.code) = v.code);--> statement-breakpoint
UPDATE "reasons" SET "applies_to" = (SELECT array_agg(DISTINCT d ORDER BY d) FROM unnest("applies_to" || ARRAY['user', 'inkAndChemical', 'paper', 'category', 'paperType', 'machine', 'product', 'client', 'vendor', 'supplier', 'department', 'designation']::text[]) AS d), "updated_at" = now()
  WHERE kind = 'record_cancel' AND upper(code) = 'OTHER' AND cardinality("applies_to") > 0;
