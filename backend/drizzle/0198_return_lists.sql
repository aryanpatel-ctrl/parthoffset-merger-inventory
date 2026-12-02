-- The return lists that were fixed words in the code (audit 2026-11-30, compat old-enums: a return's supplier decision,
-- a cancelled return's goods, where a material return goes, a GRN line's QC result, an issue slip full or part, the
-- purchase return and debit note type) become kinds of the Reasons master. Their codes stay the platform's steps (no
-- other code can be added: masters/domain/fixed-reasons); the factory keeps their words and turns a choice off. Each
-- tenant is given the words the screens showed, so nothing changes on the day.
ALTER TABLE "reasons" DROP CONSTRAINT "reasons_kind";
--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_kind" CHECK ("kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint', 'grn_reject', 'rate_change', 'gsm_change', 'stock_adjustment', 'grn_variance', 'mr_purpose', 'mr_supplementary', 'order_close', 'quantity_change', 'process_change', 'artwork_change', 'approval_cancel', 'step_edit', 'die_drawing_change', 'extra_plate', 'record_cancel', 'fg_write_off', 'customer_return', 'mr_cut', 'paper_alternative', 'supply_reassign', 'floor_role', 'payment_term', 'transport_mode', 'return_decision', 'return_disposition', 'issue_return_target', 'qc_status', 'issue_type', 'return_type', 'debit_note_type']::text[]));
--> statement-breakpoint
INSERT INTO "reasons" ("tenant_id", "kind", "code", "label", "needs_note", "applies_to")
  SELECT t.id, v.kind, v.code, v.label, false, '{}'::text[] FROM "tenants" t
  CROSS JOIN (VALUES
    ('return_decision', 'REPLACEMENT', 'Send replacement goods'),
    ('return_decision', 'DEBIT_NOTE', 'Accept a debit note'),
    ('return_disposition', 'KEPT', 'Kept'),
    ('return_disposition', 'SCRAPPED', 'Scrapped'),
    ('issue_return_target', 'STOCK', 'Back to stock (usable)'),
    ('issue_return_target', 'QUARANTINE', 'Quarantine (rejected at the machine)'),
    ('qc_status', 'PENDING', 'Not checked'),
    ('qc_status', 'PASSED', 'Accepted'),
    ('qc_status', 'PARTIAL', 'Partly rejected'),
    ('qc_status', 'FAILED', 'Rejected'),
    ('issue_type', 'FULL', 'Full'),
    ('issue_type', 'PARTIAL', 'Partial'),
    ('return_type', 'REJECTION', 'Rejected at quality check'),
    ('debit_note_type', 'REJECTION', 'Rejected goods')
  ) AS v(kind, code, label)
  ON CONFLICT DO NOTHING;
