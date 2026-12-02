-- The database checks the values the code fixes (ERPNext comparison 2026-12-01, item 4): the active/inactive status of
-- the masters that had no check (users, roles, plants, companies, tenants, approval rules: 1 active, 0 inactive; a
-- shipping label: 1, 2 deleted), and the type / kind / mode columns whose values are a list in code (GST registration,
-- address kind, an order's batch mode and artwork kind, a count's type, the stock movement types, a login attempt's
-- kind, a data move's mode). Columns whose values are typed (a dispatch type, delivery at) or come from a master
-- (machine, plate and die type: another package) or from the registry (document types) are left. A unit test
-- (test/fixed-value-checks.test.ts) compares each check with its list in code.
-- Each check is added NOT VALID (new and changed rows are checked at once) and then validated; a row of older data
-- outside the list leaves it not validated, with a notice naming it, instead of stopping the migration.
CREATE OR REPLACE FUNCTION pg_temp.add_check(tbl text, name text, expr text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = name AND conrelid = ('public.' || tbl)::regclass) THEN RETURN; END IF;
  EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s) NOT VALID', tbl, name, expr);
  BEGIN
    EXECUTE format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', tbl, name);
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE '%: older rows are outside (%): the check holds for new and changed rows; correct them, then VALIDATE CONSTRAINT %', name, expr, name;
  END;
END
$$;
--> statement-breakpoint
SELECT pg_temp.add_check('users', 'users_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('roles', 'roles_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('plants', 'plants_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('companies', 'companies_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('tenants', 'tenants_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('approval_rules', 'approval_rules_status', 'status in (0, 1)');
--> statement-breakpoint
SELECT pg_temp.add_check('shipping_labels', 'shipping_labels_status', 'status in (1, 2)');
--> statement-breakpoint
SELECT pg_temp.add_check('clients', 'clients_gst_registration_type', $$gst_registration_type in ('registered', 'composition', 'unregistered', 'sez', 'overseas')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('suppliers', 'suppliers_gst_registration_type', $$gst_registration_type in ('registered', 'composition', 'unregistered', 'sez', 'overseas')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('client_addresses', 'client_addresses_kind', $$kind in ('office', 'factory')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('orders_received', 'orders_received_batch_mode', $$batch_mode in ('auto', 'manual')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('orders_received', 'orders_received_artwork_kind', $$artwork_kind in ('new', 'repeat')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('stock_counts', 'stock_counts_count_type', $$count_type in ('full', 'partial', 'cycle', 'spot')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('stock_movements', 'stock_movements_movement_type', $$movement_type in ('opening', 'receipt', 'issue', 'issue_return', 'return_supplier', 'scrap', 'adjustment_in', 'adjustment_out', 'receipt_count_more', 'receipt_count_less', 'transfer', 'issue_to_job', 'return_from_job', 'used_by_job', 'to_job_worker', 'back_from_job_worker', 'supply_to_job_worker', 'supplied_back_to_store', 'used_at_job_worker', 'production_receipt', 'fg_qc', 'delivery', 'scrap_receipt', 'scrap_sale', 'fg_write_off', 'fg_to_order', 'customer_return', 'fg_release', 'to_rework', 'from_rework')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('auth_attempts', 'auth_attempts_kind', $$kind in ('login', 'password', 'reset')$$);
--> statement-breakpoint
SELECT pg_temp.add_check('data_move_runs', 'data_move_runs_mode', $$mode in ('apply', 'dry_run')$$);
