/**
 * The forms' own settings (owner decision 2026-10-31, round 2 question 1): read by anyone signed in, as the current
 * app's GET /inventory/settings/gst, /approval-rules and /enums (checkPermission('authenticated')), so that a form
 * offers what the server will accept and previews what it will save. Read with GET /admin/form-settings (all of
 * them) or GET /admin/form-settings/:key; every other setting needs settings_read (GET /admin/settings/:key).
 *
 * A fixed list: a setting is opened here by a decision, never by being defined. The current app's three routes have
 * no platform setting of their own (its GST round-off, receipt tolerance, GST rate list, PO self-approval and
 * quotation-review switch are not settings here; one's own "_own" rights are in GET /admin/auth/me); these are the
 * settings the platform's forms are checked against:
 */
export const FORM_SETTINGS: readonly string[] = [
  // The order form: how many days back an order may be dated, how many months back its PO, its days to deliver
  'orders.max_days_back',
  'orders.po_max_months_back',
  'orders.default_days_to_deliver',
  // The batch forms: validity months offered, months back a batch may be made (owner 2026-11-22)
  'orders.batch_validity_months',
  'orders.batch_mfg_months_back',
  // The MR form: an advance purchase must say why it is bought ahead
  'mr.advance_purchase_purpose_required',
  // The Job Sheet form: how many pieces a row may plan above what is pending
  'production.max_over_order',
  // The stock forms (reconciliations, entries, transfers, receipts): Stock Settings' frozen stock (ERPNext; 0229)
  'stock.stock_frozen_upto',
  'stock.stock_frozen_upto_days',
  // GST on the money screens: GST on purchases claimed back (kept out of the landed cost and the stock value)
  'stock.gst_input_credit',
  // The landed cost the money screens show: the PO's freight, packing and other charges in it
  'stock.value_includes_po_charges',
  // The GRN form: how much more than ordered a PO line may receive (its cap is the server's; S5b)
  'receiving.over_receipt_percent',
  // The company's local day on every form with a date (owner decision 2026-10-31): the day a rate or GSM change takes
  // effect, the days a list or the change log is filtered by
  'masters.time_zone',
];

export const isFormSetting = (key: string): boolean => FORM_SETTINGS.includes(key);
