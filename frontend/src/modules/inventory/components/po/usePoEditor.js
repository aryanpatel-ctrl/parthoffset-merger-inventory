/**
 * Editing a Purchase Order on its document page: the form, what may change, the option lists and the live totals.
 * The rules are the classic form's (pages/PurchaseOrderForm.jsx), which still creates POs:
 *   - a PO from an RFQ keeps its supplier and lines (item, rate, GST locked; quantity only up to the quotation),
 *     a revision of it may change rate and GST
 *   - a revision keeps its supplier and requisition; a line cannot go below what was received or closed short
 *   - lines ordered for an MR keep their item and unit, and no lines are added or removed
 *   - a direct PO with no MR may pick a Job Card: its MR's lines still to buy are loaded (server prefill)
 * The lists (suppliers, papers, inks, users, MRs) load only while editing.
 */
import useCompanyProfile from "../../../../hooks/useCompanyProfile";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import { supplierService } from "../../../../api/services/master.service";
import { purchaseOrderService, supplierTermsService, inventorySettingsService } from "../../../../api/services/inventoryModule.service";
import useUnsavedChanges from "../../hooks/useUnsavedChanges";
import { snapshotOf } from "../../utils/unsavedChanges.js";
import { calculatePoTotals, companyStateOf, isInterStateSupplier } from "../../utils/poCalc";
import {
  EMPTY_LINE, newLine, poToForm, supplierDetailsOf, withItemType, withMasterItem, lineFromPrefill, jobCardNoOf, validatePo,
} from "./poForm";
// The rows of a list answer: the one reader of every answer shape
import { rowsOf } from "../../../../api/rows";

const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");
const REVISION_OPEN = ["draft", "pending_approval", "approved"];

export default function usePoEditor({ po, editing }) {
  const [form, setForm] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [errors, setErrors] = useState({});
  // MR picked on this edit for a direct PO (Job Card -> MR): its number and Job Card for the header
  const [pickedMr, setPickedMr] = useState(null);
  const [pickedJobCard, setPickedJobCard] = useState("");
  const [loadingMr, setLoadingMr] = useState(false);

  const dirty = useUnsavedChanges(form, editing ? snapshot : null);

  // Fill the form from the saved PO when editing starts, and again when the PO is refreshed while nothing changed
  useEffect(() => {
    if (!editing || !po) return;
    if (form && dirty) return;
    const values = poToForm(po);
    setForm(values);
    setSnapshot(snapshotOf(values));
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, po]);

  // Back to view: forget the edit
  useEffect(() => {
    if (editing) return;
    setForm(null);
    setSnapshot(null);
    setErrors({});
    setPickedMr(null);
    setPickedJobCard("");
  }, [editing]);

  // Saved, still editing (the PO page stays in edit mode so the draft can be sent next): the form is the saved PO
  const resetFrom = useCallback((saved) => {
    if (!saved) return;
    const values = poToForm(saved);
    setForm(values);
    setSnapshot(snapshotOf(values));
    setErrors({});
  }, []);

  const discard = useCallback(() => {
    if (snapshot) setForm(snapshotOf(snapshot));
    setErrors({});
    setPickedMr(null);
    setPickedJobCard("");
  }, [snapshot]);

  // ---------------------------------------------------------------- what may change
  const status = po?.poStatus || "draft";
  const revisionNo = po?.revision || 0;
  const revisionOpen = revisionNo > 0 && REVISION_OPEN.includes(status);
  // From a quotation: this RFQ's, or an earlier RFQ's reused (re-order / order increase, sourceQuote without linkedRfq)
  const fromQuote = !!(po?.linkedRfq || form?.linkedRfq || po?.sourceQuote);
  // In a revision the rate and GST may change; the quantity stays capped at the quotation
  const lockedByQuote = fromQuote && !revisionOpen;
  const mrLinked = !!form?.materialRequisition;
  // Lines are fixed by the MR or the quotation (no lines added or removed, item and unit kept)
  const linesFixed = mrLinked || fromQuote;
  // A direct PO with no MR may still be linked to a Job Card's MR (not in a revision: the server refuses it)
  const canPickJobCard = editing && !!form && !mrLinked && !fromQuote && revisionNo === 0;

  // ---------------------------------------------------------------- suppliers
  const items = useMemo(() => form?.items || [], [form?.items]);
  const itemTypesKey = useMemo(
    () => [...new Set(items.map((i) => i.itemType).filter(Boolean))].sort().join(","),
    [items],
  );
  const hasItemsLoaded = !!items[0]?.itemType;
  // A revision keeps its supplier; a PO from an RFQ shows its supplier read-only
  const supplierLocked = fromQuote || revisionNo > 0;
  const supplierPickable = editing && !supplierLocked && hasItemsLoaded;
  // Suppliers set up for the PO's item types are the whole list (searched in the browser)
  const byTypes = useQuery({
    queryKey: ["supplier", "by-item-types", itemTypesKey],
    queryFn: async () => {
      const res = await supplierService.getByItemTypes(itemTypesKey);
      return res?.status && Array.isArray(res.data) ? res.data : [];
    },
    enabled: supplierPickable && !!itemTypesKey,
    staleTime: 60 * 1000,
    meta: { silent: true },
  });
  const filteredSuppliers = useMemo(() => byTypes.data || [], [byTypes.data]);
  const useFiltered = filteredSuppliers.length > 0;
  // Otherwise the full supplier master: a first page, and the server is searched as the user types
  const { found: foundSuppliers, search: searchSuppliers, remember: rememberSupplier, fetchByIds: fetchSuppliersByIds } =
    useRemoteSearch("/supplier/dropdown");
  const needSupplierPage = supplierPickable && byTypes.isFetched && !useFiltered;
  const { data: supplierPage, loading: supplierPageLoading } = useMultipleDropdowns(
    { rows: { endpoint: "/supplier", params: { status: 1, limit: 30 } } },
    { enabled: needSupplierPage },
  );
  const suppliers = useMemo(() => mergeById(supplierPage.rows || [], foundSuppliers), [supplierPage.rows, foundSuppliers]);
  const supplierList = useFiltered ? filteredSuppliers : suppliers;

  // The saved PO's supplier (populated with name, GST No., state) is always known
  useEffect(() => {
    if (po?.supplier && typeof po.supplier === "object") rememberSupplier(po.supplier);
  }, [po, rememberSupplier]);
  const supplierById = useCallback((supplierId) => {
    const key = idOf(supplierId);
    if (!key) return undefined;
    return [...filteredSuppliers, ...suppliers].find((s) => String(s._id) === key)
      || (idOf(po?.supplier) === key && typeof po?.supplier === "object" ? po.supplier : undefined);
  }, [filteredSuppliers, suppliers, po]);
  // A supplier chosen without its details (state for IGST) is fetched by id once
  const supplierToLoad = (() => {
    const key = idOf(form?.supplier);
    if (!editing || !key) return "";
    const known = supplierById(key);
    return known && known.state !== undefined ? "" : key;
  })();
  useEffect(() => {
    if (supplierToLoad) fetchSuppliersByIds([supplierToLoad]);
  }, [supplierToLoad, fetchSuppliersByIds]);

  // Our GST state from the company master (owner 2026-11-21)
  const companyState = companyStateOf(useCompanyProfile());
  // IGST when the place of supply is another state, decided as the server prices the PO (#9): the GSTIN on the PO
  // first, then the PO's own place of supply (same supplier), then the supplier master's state
  const isInterState = useMemo(() => {
    const key = idOf(form?.supplier);
    const supplier = supplierById(key);
    const samePo = po && idOf(po.supplier) === key;
    const own = { gstNo: form?.supplierGstNo, placeOfSupply: samePo && String(form?.supplierGstNo || "") === String(po.supplierGstNo || "") ? po.placeOfSupply : undefined };
    if (supplier && supplier.state !== undefined) return isInterStateSupplier(supplier, own, companyState);
    if (samePo) return own.gstNo && own.gstNo !== po.supplierGstNo ? isInterStateSupplier(null, own, companyState) : !!po.isInterState;
    return false;
  }, [form?.supplier, form?.supplierGstNo, supplierById, po, companyState]);

  // ---------------------------------------------------------------- other lists
  const { data: lists, loading: listsLoading } = useMultipleDropdowns(
    { users: { endpoint: "/user/dropdown", params: {} } },
    { enabled: editing },
  );
  const { data: mrLists, loading: mrListsLoading } = useMultipleDropdowns(
    { approvedMRs: { endpoint: "/inventory/material-requisition/dropdown-for-po", params: {} } },
    { enabled: canPickJobCard },
  );
  const approvedMRs = useMemo(() => mrLists.approvedMRs || [], [mrLists.approvedMRs]);
  // Job Cards that have an MR with something still to buy
  const jobCards = useMemo(() => {
    const map = new Map();
    approvedMRs.forEach((mr) => {
      const jcId = idOf(mr.jobCard);
      if (!jcId) return;
      if (!map.has(jcId)) map.set(jcId, { _id: jcId, jobCardNo: jobCardNoOf(mr.jobCard) || "Job Card", mrs: [] });
      map.get(jcId).mrs.push(mr);
    });
    return [...map.values()];
  }, [approvedMRs]);
  const mrsOfPickedJobCard = useMemo(() => jobCards.find((jc) => jc._id === pickedJobCard)?.mrs || [], [jobCards, pickedJobCard]);

  // Papers and inks from the master, for lines not fixed by an MR / quotation (typing searches the server)
  const needItems = (type) => editing && !linesFixed && items.some((i) => i.itemType === type);
  const { data: paperPage, loading: paperLoading } = useMultipleDropdowns(
    { rows: { endpoint: "/paper", params: { status: 1 } } },
    { enabled: needItems("paper") },
  );
  const { data: inkPage, loading: inkLoading } = useMultipleDropdowns(
    { rows: { endpoint: "/ink-and-chemical", params: { status: 1, limit: 100 } } },
    { enabled: needItems("ink") },
  );
  const { found: foundPapers, search: searchPapers } = useRemoteSearch("/paper/dropdown");
  const { found: foundInks, search: searchInks } = useRemoteSearch("/ink-and-chemical/dropdown");
  const papers = useMemo(() => mergeById(paperPage.rows || [], foundPapers), [paperPage.rows, foundPapers]);
  const inks = useMemo(() => mergeById(inkPage.rows || [], foundInks), [inkPage.rows, foundInks]);

  // Active rate contracts of the chosen supplier (#27): a line drawing on one takes its rate
  const supplierKey = idOf(form?.supplier);
  const contracts = useQuery({
    queryKey: ["inventory", "supplierTerms", "contracts", supplierKey],
    queryFn: async ({ signal }) => (await supplierTermsService.listContracts({ supplier: supplierKey, contractStatus: "active" }, { signal }))?.data ?? [],
    enabled: editing && !!supplierKey,
    staleTime: 60 * 1000,
  });
  const contractLinesFor = useCallback((line) => (Array.isArray(contracts.data) ? contracts.data : []).flatMap((c) => (c.items || [])
    .filter((l) => (l.item && line.item ? String(l.item) === idOf(line.item) : String(l.itemName || "").trim().toLowerCase() === String(line.itemName || "").trim().toLowerCase()))
    .map((l) => ({ contract: c, line: l }))), [contracts.data]);
  // GST round-off setting (round_off_gst_values): the preview uses the same option as the server
  const gstSettings = useQuery({ queryKey: ["inventory", "settings", "gst"], queryFn: () => inventorySettingsService.getGst(), staleTime: 60 * 1000, enabled: editing });
  const roundOff = !!gstSettings.data?.data?.roundOff;

  // ---------------------------------------------------------------- totals (the server's GST engine, live)
  const totals = useMemo(() => (form ? calculatePoTotals(form.items || [], {
    // PO-level discount: not on the form; the PO keeps its stored one (as the server does)
    discountPercent: form.discountPercent ?? po?.discountPercent,
    freightCharges: form.freightCharges,
    packingCharges: form.packingCharges,
    otherCharges: form.otherCharges,
    isInterState,
    roundOff,
  }) : null), [form, po?.discountPercent, isInterState, roundOff]);

  // ---------------------------------------------------------------- changes
  const clearError = (field) => setErrors((prev) => (prev[field] ? { ...prev, [field]: null } : prev));
  const change = useCallback((field, value) => {
    setForm((prev) => {
      const next = { ...prev, [field]: value };
      // A supplier picked fills its GSTIN, address and contact
      if (field === "supplier" && value) Object.assign(next, supplierDetailsOf(supplierById(value)));
      return next;
    });
    clearError(field);
  }, [supplierById]);

  const changeItems = useCallback((next) => {
    setForm((prev) => ({ ...prev, items: next }));
    setErrors((prev) => (prev.items || prev.rows ? { ...prev, items: null, rows: null } : prev));
  }, []);
  // One line changed (functional update: fast typing never loses a keystroke)
  const setLine = useCallback((index, patch) => {
    setForm((prev) => ({ ...prev, items: (prev.items || []).map((l, i) => (i === index ? { ...l, ...patch } : l)) }));
    setErrors((prev) => (prev.rows?.[index] ? { ...prev, items: null, rows: { ...prev.rows, [index]: null } } : prev));
  }, []);
  const setLineType = useCallback((index, itemType) => setForm((prev) => ({
    ...prev, items: prev.items.map((l, i) => (i === index ? withItemType(l, itemType) : l)),
  })), []);
  const pickItem = useCallback((index, recordId) => {
    setForm((prev) => ({
      ...prev,
      items: prev.items.map((l, i) => {
        if (i !== index) return l;
        const list = l.itemType === "paper" ? papers : inks;
        return withMasterItem(l, list.find((r) => String(r._id) === String(recordId)));
      }),
    }));
  }, [papers, inks]);
  const addLine = useCallback(() => changeItems([...(form?.items || []), newLine()]), [form?.items, changeItems]);

  // Job Card -> its MR's lines still to buy (one MR: at once; several: the MR is picked next)
  const loadMr = useCallback(async (mr) => {
    if (!mr) return;
    setLoadingMr(true);
    try {
      const res = await purchaseOrderService.prefillFromMr(mr._id);
      const prefill = res?.data?.data || res?.data || {};
      const lines = (prefill.lines || []).map(lineFromPrefill);
      setPickedMr({ _id: mr._id, requisitionNo: mr.requisitionNo || mr.mrNumber, jobCardNo: jobCardNoOf(mr.jobCard) });
      setForm((prev) => ({ ...prev, materialRequisition: mr._id, items: lines.length ? lines : [newLine()] }));
      return lines.length;
    } finally {
      setLoadingMr(false);
    }
  }, []);
  const pickJobCard = useCallback((jobCardId) => {
    setPickedJobCard(jobCardId);
    const mrs = jobCards.find((jc) => jc._id === jobCardId)?.mrs || [];
    return mrs.length === 1 ? loadMr(mrs[0]) : Promise.resolve(null);
  }, [jobCards, loadMr]);
  const pickMr = useCallback((mrId) => loadMr(mrsOfPickedJobCard.find((m) => String(m._id) === String(mrId))), [mrsOfPickedJobCard, loadMr]);

  const validate = useCallback(() => {
    const errs = validatePo(form || {}, { fromQuote });
    setErrors(errs);
    return errs;
  }, [form, fromQuote]);

  return {
    form, setForm, errors, setErrors, dirty, discard, resetFrom, validate, change, changeItems, setLine, setLineType, pickItem, addLine,
    totals, isInterState, roundOff,
    flags: { fromQuote, lockedByQuote, mrLinked, linesFixed, revisionOpen, revisionNo, supplierLocked, hasItemsLoaded, canPickJobCard },
    suppliers: {
      list: supplierList, filtered: useFiltered, byId: supplierById, search: useFiltered ? undefined : searchSuppliers,
      loading: byTypes.isFetching || (!useFiltered && supplierPageLoading), remember: rememberSupplier,
    },
    items: { papers, inks, searchPapers, searchInks, paperLoading, inkLoading, contractLinesFor },
    users: rowsOf(lists.users), usersLoading: listsLoading,
    jobCard: { list: jobCards, picked: pickedJobCard, mrs: mrsOfPickedJobCard, pickedMr, loading: mrListsLoading || loadingMr, pickJobCard, pickMr },
  };
}
