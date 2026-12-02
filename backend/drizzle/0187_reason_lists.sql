-- Three lists that were typed in code become kinds of the Reasons master (owner 2026-11-21: "all the thing from the
-- master"), each starting with the list the code had (modules/masters/domain/standard-values LISTED_REASONS, used while a
-- company has none of its own, so nothing changes on the day):
--   floor_role      an employee's role on the floor (was the CHECK floor_people_role)
--   payment_term    the payment terms an RFQ, a PO and a supplier keep (was purchasing/domain/payment-terms)
--   transport_mode  a PO's mode of transport (was po.service TRANSPORT_MODES)
-- A supplier's terms typed before the list ("30", "Net 30 days") are kept as the list's code where one fits; the rest
-- stay as they are (shown as typed, refused only when changed).
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";
--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative', 'supply_reassign', 'floor_role', 'payment_term', 'transport_mode']::text[]));
--> statement-breakpoint
ALTER TABLE "floor_people" DROP CONSTRAINT "floor_people_role";
--> statement-breakpoint
UPDATE "suppliers" s SET "payment_terms" = m.code, "updated_at" = now() FROM (
  SELECT id, CASE
    WHEN t in ('advance', 'cod', 'immediate', 'net_7', 'net_15', 'net_30', 'net_45', 'net_60', 'net_90') THEN t
    WHEN t in ('cash on delivery', 'c.o.d', 'c.o.d.') THEN 'cod'
    WHEN t ~ '^(net[ _-]?)?[0-9]{1,3}( ?days?)?$' THEN (CASE WHEN n = 0 THEN 'immediate' WHEN n in (7, 15, 30, 45, 60, 90) THEN 'net_' || n END)
  END AS code
  FROM (SELECT id, lower(regexp_replace(trim("payment_terms"), '\s+', ' ', 'g')) AS t, substring("payment_terms" from '[0-9]{1,3}')::int AS n
    FROM "suppliers" WHERE "payment_terms" IS NOT NULL) x
) m WHERE m.id = s.id AND m.code IS NOT NULL AND m.code <> s."payment_terms";
