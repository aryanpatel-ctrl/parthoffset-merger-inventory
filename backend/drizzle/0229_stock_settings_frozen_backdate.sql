-- Stock Settings as ERPNext's (ERPNext comparison 2026-12-01, item 21; package P4): one model for which stock dates are
-- closed, ERPNext's, in place of the two the platform had:
--   - the open window (setting stock.open_months_back: this month and N months back) → Freeze Stocks Older Than (Days)
--     (stock.stock_frozen_upto_days): N months back becomes 31 × (N + 1) days, so the whole earlier month stays open as
--     it did; the default is 62 days (the window's default, 1 month back)
--   - the closed stock periods (stock_period_closes: closed through a month) → Stock Frozen Up To (stock.stock_frozen_upto),
--     per company: the last day of the month closed. The table goes
-- and two rights (ERPNext: Role Allowed to Create/Edit Back-dated Transactions, Role allowed to edit frozen stock):
--   - stock_backdate to every role (and user's extra rights) holding a right that posts stock on a date it is given
--     (stock_post; stockAdjustment_post; GRNs and their QC: grn_create, grn_qc, grn_post; purchaseReturn_update;
--     dispatch_create, customerReturn_create; production: jobcardgenerate_update, fgQc_decide, fgStock_adjust), so
--     whoever posted stock on an earlier date may still post before an item's last movement (the owner may narrow it)
--   - stock_frozen_edit to every role holding stockPeriod_reopen (who could open a closed month and post in it);
--     stockPeriod_close and stockPeriod_reopen go (closing is setting Stock Frozen Up To: settings_manage)

-- 1. The closed periods → Stock Frozen Up To, per company (a value already set there stays)
INSERT INTO "settings" (tenant_id, company_id, plant_id, key, value, updated_by)
SELECT c.tenant_id, c.company_id, NULL, 'stock.stock_frozen_upto',
       to_jsonb(to_char((to_date(c.closed_through || '-01', 'YYYY-MM-DD') + interval '1 month' - interval '1 day')::date, 'YYYY-MM-DD')), c.updated_by
FROM "stock_period_closes" c
WHERE c.closed_through ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
  AND NOT EXISTS (SELECT 1 FROM "settings" s WHERE s.tenant_id = c.tenant_id AND s.company_id = c.company_id AND s.plant_id IS NULL AND s.key = 'stock.stock_frozen_upto');
--> statement-breakpoint
DROP TABLE IF EXISTS "stock_period_closes";
--> statement-breakpoint

-- 2. The open window → Freeze Stocks Older Than (Days), at the same level (a whole number 0–12 months; anything else
--    falls back to the default, as the platform read it)
INSERT INTO "settings" (tenant_id, company_id, plant_id, key, value, updated_by)
SELECT s.tenant_id, s.company_id, s.plant_id, 'stock.stock_frozen_upto_days', to_jsonb(31 * ((s.value #>> '{}')::int + 1)), s.updated_by
FROM "settings" s
WHERE s.key = 'stock.open_months_back' AND jsonb_typeof(s.value) = 'number' AND (s.value #>> '{}') ~ '^([0-9]|1[0-2])$'
  AND NOT EXISTS (SELECT 1 FROM "settings" d WHERE d.tenant_id = s.tenant_id AND d.key = 'stock.stock_frozen_upto_days'
                    AND d.company_id IS NOT DISTINCT FROM s.company_id AND d.plant_id IS NOT DISTINCT FROM s.plant_id);
--> statement-breakpoint
DELETE FROM "settings" WHERE key = 'stock.open_months_back';
--> statement-breakpoint

-- 3. The rights: given where the closest right is held, the period rights taken off (roles, and users' own extra and
--    revoked rights)
UPDATE "roles" r SET "permissions" = (
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}'::text[]) FROM unnest(
    r."permissions"
    || CASE WHEN r."permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust']::text[] THEN ARRAY['stock_backdate'] ELSE '{}'::text[] END
    || CASE WHEN 'stockPeriod_reopen' = ANY (r."permissions") THEN ARRAY['stock_frozen_edit'] ELSE '{}'::text[] END
  ) AS p WHERE p NOT IN ('stockPeriod_close', 'stockPeriod_reopen'))
WHERE r."permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust', 'stockPeriod_close', 'stockPeriod_reopen']::text[];
--> statement-breakpoint
UPDATE "users" u SET "extra_permissions" = (
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}'::text[]) FROM unnest(
    u."extra_permissions"
    || CASE WHEN u."extra_permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust']::text[] THEN ARRAY['stock_backdate'] ELSE '{}'::text[] END
    || CASE WHEN 'stockPeriod_reopen' = ANY (u."extra_permissions") THEN ARRAY['stock_frozen_edit'] ELSE '{}'::text[] END
  ) AS p WHERE p NOT IN ('stockPeriod_close', 'stockPeriod_reopen'))
WHERE u."extra_permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust', 'stockPeriod_close', 'stockPeriod_reopen']::text[];
--> statement-breakpoint
UPDATE "users" u SET "revoked_permissions" = (
  SELECT coalesce(array_agg(DISTINCT p ORDER BY p), '{}'::text[]) FROM unnest(
    u."revoked_permissions"
    || CASE WHEN u."revoked_permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust']::text[] THEN ARRAY['stock_backdate'] ELSE '{}'::text[] END
    || CASE WHEN 'stockPeriod_reopen' = ANY (u."revoked_permissions") THEN ARRAY['stock_frozen_edit'] ELSE '{}'::text[] END
  ) AS p WHERE p NOT IN ('stockPeriod_close', 'stockPeriod_reopen'))
WHERE u."revoked_permissions" && ARRAY['stock_post', 'stockAdjustment_post', 'grn_create', 'grn_qc', 'grn_post', 'purchaseReturn_update', 'dispatch_create', 'customerReturn_create', 'jobcardgenerate_update', 'fgQc_decide', 'fgStock_adjust', 'stockPeriod_close', 'stockPeriod_reopen']::text[];
