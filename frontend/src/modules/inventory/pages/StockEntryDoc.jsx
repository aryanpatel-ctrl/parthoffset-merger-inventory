import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate, useParams } from "react-router-dom";
import { Box, Checkbox, Flex, FormControl, IconButton, Input, Select, SimpleGrid, Spinner, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import apiClient from "../../../api/client";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import ErpFormPage from "../../../shared/erp/ErpFormPage";
import { ErpFields, ErpGrid, ErpSection, ErpTimeline } from "../../../shared/erp";
import { formatDate, formatDateTime } from "../../../shared/doc/format.js";
import { CustomFormLabel } from "../../../shared/components/forms";
import { ReasonDialog } from "../components";
import useInventoryEnums from "../hooks/useInventoryEnums";
import { StatusBadge } from "../../../shared/list/StatusParts";
import { STOCK_ENTRY_STATUS } from "./StockEntry";

const PATH = "/inventory/stock-entries";
const LIST = "/admin/inventory/stock-entry";
const today = () => new Date().toLocaleDateString("en-CA");
const money = (v) => (v === null || v === undefined ? "-" : Number(v).toLocaleString("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }));
const errorOf = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
const emptyRow = () => ({ key: Math.random().toString(36).slice(2), itemId: "", itemName: "", stockUom: "", uoms: [], sourceStorageLocationId: "", targetStorageLocationId: "", batch: "", qty: "", uom: "", basicRate: "", isFinishedItem: true, setBasicRateManually: false });
const placeName = (places, id) => places.find((p) => p._id === id)?.name || "-";

/** An item box: type part of its name or code, pick it from what matches */
function ItemPicker({ value, onPick, testId }) {
  const [text, setText] = useState(value || "");
  const [found, setFound] = useState([]);
  const [open, setOpen] = useState(false);
  useEffect(() => { setText(value || ""); }, [value]);
  useEffect(() => {
    if (!open || text.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => {
      apiClient.get(`${PATH}/items?q=${encodeURIComponent(text.trim())}`).then((res) => setFound(res.data || [])).catch(() => setFound([]));
    }, 250);
    return () => clearTimeout(t);
  }, [text, open]);
  return (
    <Box position="relative" minW="14rem">
      <Input size="sm" value={text} placeholder="Type 2 letters of the item" aria-label="Item" data-testid={testId}
        onChange={(e) => { setText(e.target.value); setOpen(true); }} onBlur={() => setTimeout(() => setOpen(false), 200)} onFocus={() => setOpen(true)} />
      {open && found.length > 0 && (
        <Box position="absolute" zIndex={10} bg="white" border="1px solid" borderColor="border.default" borderRadius="md" mt={1} w="100%" maxH="14rem" overflowY="auto" boxShadow="md">
          {found.map((i) => (
            <Box key={i._id} px={3} py={1.5} fontSize="sm" cursor="pointer" _hover={{ bg: "bg.subtle" }} onMouseDown={() => { onPick(i); setText(i.said || i.name); setOpen(false); }}>
              {i.said || i.name} <Text as="span" color="fg.subtle">· {i.code} · {i.stockUom}</Text>
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

/**
 * Stock Entry (ERPNext: Stock Entry) page: /admin/inventory/stock-entry/new and /:id. Its type (a Material Receipt,
 * Material Issue or Repack one), posting date, default source and target places and its rows; as ERPNext's form:
 * Details, Items, Totals, then the activity. One button per step: Save (a draft), Submit for Approval, Approve (Reject
 * beside it), Submit (posts it to stock), Amend a cancelled one; Cancel beside the step (reverses a submitted one).
 */
export default function StockEntryDoc() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const { options: enumOptions, labelOf } = useInventoryEnums();
  const [entry, setEntry] = useState(null);
  const [form, setForm] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [types, setTypes] = useState([]);
  const [plants, setPlants] = useState([]);
  const [places, setPlaces] = useState([]);
  const [asking, setAsking] = useState(null);
  const [error, setError] = useState(null);

  const formOf = (e) => ({
    plantId: e?.plantId || "", stockEntryTypeId: e?.stockEntryTypeId || "", postingDate: e?.postingDate || today(), fromStorageLocationId: e?.fromStorageLocationId || "",
    toStorageLocationId: e?.toStorageLocationId || "", reasonCode: e?.reasonCode || "", remarks: e?.remarks || "",
    items: e ? e.items.map((r) => ({ ...emptyRow(), ...r, key: r._id, qty: String(r.qty), basicRate: r.basicRate === null ? "" : String(r.basicRate), sourceStorageLocationId: r.sourceStorageLocationId || "", targetStorageLocationId: r.targetStorageLocationId || "", uoms: [] })) : [emptyRow()],
  });
  const load = useCallback(async () => {
    if (isNew) { setEntry(null); setForm(formOf(null)); return; }
    try {
      const res = await apiClient.get(`${PATH}/${id}`);
      setEntry(res.data);
      setForm(formOf(res.data));
      setDirty(false);
    } catch (err) { setError(errorOf(err, "Could not open the Stock Entry")); }
  }, [id, isNew]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    apiClient.get("/inventory/stock-entry-types/options").then((res) => setTypes(res.data?.types || [])).catch(() => setTypes([]));
    if (hasPermission("stockEntry_create")) apiClient.get(`${PATH}/plants`).then((res) => setPlants(res.data || [])).catch(() => setPlants([]));
  }, []);
  const plantId = form?.plantId || entry?.plantId || plants[0]?._id || "";
  useEffect(() => {
    if (!plantId || !(hasPermission("stockEntry_create") || hasPermission("stockEntry_update"))) return;
    apiClient.get(`${PATH}/places?plantId=${plantId}`).then((res) => setPlaces(res.data || [])).catch(() => setPlaces([]));
  }, [plantId]);
  useEffect(() => {
    if (form && !form.stockEntryTypeId && types.length) setForm((f) => ({ ...f, stockEntryTypeId: types.find((t) => t.purpose === "material_receipt")?._id || types[0]._id }));
  }, [types, form?.stockEntryTypeId]);

  const editable = isNew || ["draft", "rejected"].includes(entry?.status);
  const type = types.find((t) => t._id === form?.stockEntryTypeId);
  const purpose = type?.purpose || entry?.purpose;
  const set = (key, value) => { setForm((f) => ({ ...f, [key]: value })); setDirty(true); };
  const setRow = (key, patch) => { setForm((f) => ({ ...f, items: f.items.map((r) => (r.key === key ? { ...r, ...patch } : r)) })); setDirty(true); };

  const bodyOf = () => ({
    ...(isNew ? { plantId: plantId || undefined } : {}),
    stockEntryTypeId: form.stockEntryTypeId, postingDate: form.postingDate, fromStorageLocationId: form.fromStorageLocationId || null, toStorageLocationId: form.toStorageLocationId || null,
    reasonCode: form.reasonCode || null, remarks: form.remarks || null,
    items: form.items.filter((r) => r.itemId).map((r) => {
      const base = { itemId: r.itemId, qty: Number(r.qty), uom: r.uom || r.stockUom || undefined, batch: r.batch || undefined };
      const rate = r.basicRate === "" || r.basicRate === null || r.basicRate === undefined ? null : Number(r.basicRate);
      if (purpose === "material_issue") return { ...base, sourceStorageLocationId: r.sourceStorageLocationId || null, targetStorageLocationId: null };
      if (purpose === "material_receipt") return { ...base, sourceStorageLocationId: null, targetStorageLocationId: r.targetStorageLocationId || null, basicRate: rate };
      // Repack: a consumed row out of its source (or the default), a made one into its target (or the default)
      if (r.side === "out" || (!r.side && r.sourceStorageLocationId)) return { ...base, sourceStorageLocationId: r.sourceStorageLocationId || form.fromStorageLocationId || null, targetStorageLocationId: null };
      return {
        ...base, sourceStorageLocationId: null, targetStorageLocationId: r.targetStorageLocationId || form.toStorageLocationId || null,
        isFinishedItem: !!r.isFinishedItem, setBasicRateManually: !!r.isFinishedItem && !!r.setBasicRateManually, basicRate: !r.isFinishedItem || r.setBasicRateManually ? rate : null,
      };
    }),
  });

  const run = async (work, title, message, after) => {
    setBusy(true);
    try {
      const res = await work();
      showSuccess(title, message(res.data));
      setDirty(false);
      if (after) after(res.data); else { setEntry(res.data); setForm(formOf(res.data)); }
    } catch (err) {
      showError(`${title.replace(/d$/, "")} failed`, errorOf(err, "The server refused it"));
    } finally { setBusy(false); }
  };
  const save = () => run(() => (isNew ? apiClient.post(PATH, bodyOf()) : apiClient.put(`${PATH}/${id}`, bodyOf())), "Saved", (d) => `${d.number} is saved as a draft.`,
    isNew ? (d) => navigate(`${LIST}/${d._id}`, { replace: true }) : undefined);
  const step = (action, title, message, body = {}) => run(() => apiClient.post(`${PATH}/${id}/${action}`, body), title, message,
    action === "amend" ? (d) => navigate(`${LIST}/${d._id}`) : undefined);

  if (error) return <Box p={6}><Text color="red.500">{error}</Text></Box>;
  if (!form) return <Box p={6}><Spinner size="sm" /></Box>;

  const status = entry?.status || "draft";
  const mayApprove = hasPermission("stockEntry_approve");
  const mayPost = hasPermission("stockEntry_post");
  const mayEdit = hasPermission(isNew ? "stockEntry_create" : "stockEntry_update");
  const primaryAction = (() => {
    if (editable && (isNew || dirty)) return mayEdit ? { label: "Save", onClick: save, isLoading: busy } : null;
    if (editable) return mayEdit ? { label: "Submit for Approval", onClick: () => step("submit", "Submitted", (d) => `${d.number} waits for approval at ${money(d.submittedValue)}.`) } : null;
    if (status === "pending_approval" && mayApprove) return { label: "Approve", onClick: () => step("approve", "Approved", (d) => `${d.number} is approved${d.status === "approved" ? ": submit it to post the stock." : "; it waits for its next approval."}`) };
    if (status === "approved" && mayPost) return { label: "Submit", tooltip: "Posts its rows to stock", onClick: () => step("post", "Submitted", (d) => `${d.number} is posted to stock: ${d.items.length} row${d.items.length === 1 ? "" : "s"}.`) };
    if (status === "cancelled" && hasPermission("stockEntry_create")) return { label: "Amend", onClick: () => step("amend", "Amended", (d) => `${d.number} is a new draft made from ${entry.number}.`) };
    return null;
  })();
  const secondaryAction = (() => {
    if (status === "pending_approval" && mayApprove) return { label: "Reject", danger: true, onClick: () => setAsking("reject") };
    if (!isNew && ["draft", "rejected", "approved", "submitted"].includes(status) && hasPermission("stockEntry_update") && (status !== "submitted" || mayPost)) return { label: "Cancel", danger: true, onClick: () => setAsking("cancel") };
    return null;
  })();

  const rowsShown = editable ? form.items : entry.items;
  const isOut = (r) => (purpose === "material_issue") || (purpose === "repack" && (r.side === "out" || (!r.side && !!r.sourceStorageLocationId)));
  const editColumns = (
    <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="md">
      <Table size="sm" data-testid="stock-entry-items">
        <Thead bg="bg.subtle">
          <Tr>
            <Th>No.</Th><Th>Item</Th>
            {purpose === "repack" && <Th>Consumed / Made</Th>}
            {purpose !== "material_receipt" && <Th>Source Warehouse</Th>}
            {purpose !== "material_issue" && <Th>Target Warehouse</Th>}
            <Th>Batch</Th><Th isNumeric>Qty</Th><Th>UOM</Th>
            {purpose !== "material_issue" && <Th isNumeric>Basic Rate</Th>}
            {purpose === "repack" && <Th>Finished Item</Th>}
            {purpose === "repack" && <Th>Rate Set by Hand</Th>}
            <Th />
          </Tr>
        </Thead>
        <Tbody>
          {form.items.map((r, i) => {
            const out = isOut(r);
            return (
              <Tr key={r.key}>
                <Td fontSize="xs" color="fg.subtle">{i + 1}</Td>
                <Td><ItemPicker value={r.itemName} testId={`item-${i + 1}`} onPick={(it) => setRow(r.key, { itemId: it._id, itemName: it.name, stockUom: it.stockUom, uoms: it.uoms || [], uom: it.stockUom })} /></Td>
                {purpose === "repack" && (
                  <Td>
                    <Select size="sm" value={out ? "out" : "in"} aria-label="Consumed or made"
                      onChange={(e) => setRow(r.key, e.target.value === "out" ? { side: "out", targetStorageLocationId: "", sourceStorageLocationId: r.sourceStorageLocationId || form.fromStorageLocationId } : { side: "in", sourceStorageLocationId: "", targetStorageLocationId: r.targetStorageLocationId || form.toStorageLocationId })}>
                      <option value="out">Consumed</option><option value="in">Made</option>
                    </Select>
                  </Td>
                )}
                {purpose !== "material_receipt" && (
                  <Td>{(purpose === "material_issue" || out) ? (
                    <Select size="sm" value={r.sourceStorageLocationId} placeholder="Default Source" aria-label="Source Warehouse" onChange={(e) => setRow(r.key, { sourceStorageLocationId: e.target.value })}>
                      {places.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </Select>
                  ) : "-"}</Td>
                )}
                {purpose !== "material_issue" && (
                  <Td>{(purpose === "material_receipt" || !out) ? (
                    <Select size="sm" value={r.targetStorageLocationId} placeholder="Default Target" aria-label="Target Warehouse" onChange={(e) => setRow(r.key, { targetStorageLocationId: e.target.value })}>
                      {places.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </Select>
                  ) : "-"}</Td>
                )}
                <Td><Input size="sm" w="7rem" value={r.batch} aria-label="Batch" onChange={(e) => setRow(r.key, { batch: e.target.value })} /></Td>
                <Td isNumeric><Input size="sm" w="6rem" type="number" min="0" value={r.qty} aria-label="Qty" onChange={(e) => setRow(r.key, { qty: e.target.value })} /></Td>
                <Td>
                  <Select size="sm" w="6rem" value={r.uom || r.stockUom} aria-label="UOM" onChange={(e) => setRow(r.key, { uom: e.target.value })}>
                    {[...new Set([r.stockUom, r.uom, ...(r.uoms || [])].filter(Boolean))].map((u) => <option key={u} value={u}>{u}</option>)}
                  </Select>
                </Td>
                {purpose !== "material_issue" && (
                  <Td isNumeric>{(purpose === "material_receipt" || (!out && (!r.isFinishedItem || r.setBasicRateManually))) ? (
                    <Input size="sm" w="7rem" type="number" min="0" value={r.basicRate} placeholder="Lot's rate" aria-label="Basic Rate" onChange={(e) => setRow(r.key, { basicRate: e.target.value })} />
                  ) : <Text fontSize="xs" color="fg.subtle">{out ? "Lot's rate" : "From consumed"}</Text>}</Td>
                )}
                {purpose === "repack" && <Td>{!out && <Checkbox size="sm" isChecked={r.isFinishedItem} onChange={(e) => setRow(r.key, { isFinishedItem: e.target.checked, ...(e.target.checked ? {} : { setBasicRateManually: false }) })} aria-label="Finished Item" />}</Td>}
                {purpose === "repack" && <Td>{!out && r.isFinishedItem && <Checkbox size="sm" isChecked={r.setBasicRateManually} onChange={(e) => setRow(r.key, { setBasicRateManually: e.target.checked })} aria-label="Rate Set by Hand" />}</Td>}
                <Td><IconButton size="xs" variant="ghost" aria-label="Remove row" icon={<FiTrash2 />} isDisabled={form.items.length === 1} onClick={() => { setForm((f) => ({ ...f, items: f.items.filter((x) => x.key !== r.key) })); setDirty(true); }} /></Td>
              </Tr>
            );
          })}
        </Tbody>
      </Table>
      <Flex p={2}><IconButton size="xs" aria-label="Add row" icon={<FiPlus />} onClick={() => { setForm((f) => ({ ...f, items: [...f.items, { ...emptyRow(), side: purpose === "repack" ? "out" : undefined }] })); setDirty(true); }} /></Flex>
    </Box>
  );
  const readColumns = [
    { key: "item", label: "Item", render: (r) => `${r.itemName} (${r.itemCode})` },
    ...(purpose !== "material_receipt" ? [{ key: "s", label: "Source Warehouse", render: (r) => r.sourceName || "-" }] : []),
    ...(purpose !== "material_issue" ? [{ key: "t", label: "Target Warehouse", render: (r) => r.targetName || "-" }] : []),
    { key: "batch", label: "Batch", render: (r) => r.batch || "-" },
    { key: "qty", label: "Qty", isNumeric: true, render: (r) => `${r.qty} ${r.uom}` },
    ...(purpose === "repack" ? [{ key: "fin", label: "Finished Item", render: (r) => (r.targetStorageLocationId ? (r.isFinishedItem ? (r.setBasicRateManually ? "Yes (rate by hand)" : "Yes") : "No") : "-") }] : []),
    { key: "rate", label: "Valuation Rate", isNumeric: true, render: (r) => (r.valuationRate === null ? "-" : `${money(r.valuationRate)} / ${r.stockUom}`) },
    { key: "amount", label: "Amount", isNumeric: true, render: (r) => money(r.amount) },
  ];
  const history = [...(entry?.history || [])].reverse().map((h, i) => ({
    key: i, by: h.by, at: h.at, text: h.action === "create" ? "created this" : (h.changes || []).some((c) => c.field === "status") ? `moved it to ${STOCK_ENTRY_STATUS[(h.changes.find((c) => c.field === "status") || {}).to]?.label || "a new step"}` : "changed it", detail: h.reason || undefined,
  }));

  return (
    <>
      <Helmet><title>{entry?.number || "New Stock Entry"} | Parthoffset</title></Helmet>
      <ErpFormPage
        title={entry?.number || "New Stock Entry"}
        docName={entry ? `${entry.stockEntryTypeName}: ${entry.number}` : "New Stock Entry"}
        breadcrumbs={[{ label: "Stock" }, { label: "Stock Entry", to: LIST }]}
        indicator={<StatusBadge tabs={STOCK_ENTRY_STATUS} status={dirty && !isNew ? "draft" : status} label={dirty && !isNew ? "Not Saved" : undefined} />}
        primaryAction={primaryAction}
        secondaryAction={secondaryAction}
        busy={busy}
        meta={entry ? [
          { key: "made", text: `${entry.createdByName || "Someone"} created this`, at: entry.createdAt },
          entry.submittedAt ? { key: "sub", text: `${entry.submittedByName || "Someone"} submitted it for approval`, at: entry.submittedAt } : null,
          entry.postedAt ? { key: "post", text: `${entry.postedByName || "Someone"} submitted it to stock`, at: entry.postedAt } : null,
        ].filter(Boolean) : []}
        activity={entry ? <Box px={{ base: 3, md: 5 }} py={4}><Text fontSize="sm" fontWeight="semibold" mb={3}>Activity</Text><ErpTimeline items={history} when={(d) => formatDateTime(d)} /></Box> : null}
      >
        <ErpSection title="Details" testId="stock-entry-details">
          {editable ? (
            <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
              <FormControl isRequired>
                <CustomFormLabel>Stock Entry Type</CustomFormLabel>
                <Select size="sm" aria-label="Stock Entry Type" value={form.stockEntryTypeId} isDisabled={!isNew} onChange={(e) => set("stockEntryTypeId", e.target.value)}>
                  {types.map((t) => <option key={t._id} value={t._id}>{t.name}{t.name !== t.purposeLabel ? ` (${t.purposeLabel})` : ""}</option>)}
                </Select>
              </FormControl>
              <FormControl isRequired>
                <CustomFormLabel>Posting Date</CustomFormLabel>
                <Input size="sm" type="date" aria-label="Posting Date" max={today()} value={form.postingDate} onChange={(e) => set("postingDate", e.target.value)} />
              </FormControl>
              {isNew && plants.length > 1 && (
                <FormControl>
                  <CustomFormLabel>Plant</CustomFormLabel>
                  <Select size="sm" aria-label="Plant" value={plantId} onChange={(e) => set("plantId", e.target.value)}>
                    {plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </Select>
                </FormControl>
              )}
              {purpose !== "material_receipt" && (
                <FormControl>
                  <CustomFormLabel>Default Source Warehouse</CustomFormLabel>
                  <Select size="sm" aria-label="Default Source Warehouse" placeholder="None" value={form.fromStorageLocationId} onChange={(e) => set("fromStorageLocationId", e.target.value)}>
                    {places.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </Select>
                </FormControl>
              )}
              {purpose !== "material_issue" && (
                <FormControl>
                  <CustomFormLabel>Default Target Warehouse</CustomFormLabel>
                  <Select size="sm" aria-label="Default Target Warehouse" placeholder="None" value={form.toStorageLocationId} onChange={(e) => set("toStorageLocationId", e.target.value)}>
                    {places.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </Select>
                </FormControl>
              )}
              <FormControl>
                <CustomFormLabel>Reason</CustomFormLabel>
                <Select size="sm" aria-label="Reason" placeholder="None" value={form.reasonCode} onChange={(e) => set("reasonCode", e.target.value)}>
                  {enumOptions("adjustmentReasons").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </Select>
              </FormControl>
              <FormControl gridColumn={{ md: "span 2" }}>
                <CustomFormLabel>Remarks</CustomFormLabel>
                <Textarea size="sm" rows={1} aria-label="Remarks" value={form.remarks} onChange={(e) => set("remarks", e.target.value)} />
              </FormControl>
            </SimpleGrid>
          ) : (
            <ErpFields columns={[
              // Its purpose only when its type is named otherwise (a "Material Receipt" type is a Material Receipt)
              [{ label: "Stock Entry Type", value: entry.stockEntryTypeName }, ...(entry.purposeLabel !== entry.stockEntryTypeName ? [{ label: "Purpose", value: entry.purposeLabel }] : []), { label: "Plant", value: entry.plantName }],
              [{ label: "Posting Date", value: formatDate(entry.postingDate) }, { label: "Default Source Warehouse", value: entry.fromName }, { label: "Default Target Warehouse", value: entry.toName }],
              [{ label: "Reason", value: entry.reasonCode ? labelOf("adjustmentReasons", entry.reasonCode) || entry.reasonLabel : null }, { label: "Remarks", value: entry.remarks }],
            ]} />
          )}
          {purpose === "repack" && editable && (
            <Text mt={3} fontSize="xs" color="fg.subtle">Repack: the finished items take the value the consumed rows give out, less the other items made at their own rate and the finished items rated by hand, shared by their quantity.</Text>
          )}
        </ErpSection>
        <ErpSection title="Items" testId="stock-entry-items-section">
          {editable ? editColumns : <ErpGrid columns={readColumns} rows={rowsShown} testId="stock-entry-rows" />}
        </ErpSection>
        {entry && (
          <ErpSection title="Totals">
            <ErpFields columns={[
              [{ label: "Total Outgoing Value", value: money(entry.totalOutgoingValue) }],
              [{ label: "Total Incoming Value", value: money(entry.totalIncomingValue) }],
              [{ label: "Total Value Difference (Incoming − Outgoing)", value: money(entry.valueDifference) }],
            ]} />
          </ErpSection>
        )}
      </ErpFormPage>

      <ReasonDialog
        isOpen={!!asking}
        title={asking === "reject" ? `Reject ${entry?.number}?` : `Cancel ${entry?.number}?`}
        prompt={asking === "reject" ? "It goes back to its maker to be changed and submitted again." : status === "submitted" ? "Its stock movements are reversed (refused when what it brought in or made was used since)." : "It is cancelled as it is: nothing moved yet."}
        placeholder={asking === "reject" ? "Why is it rejected?" : "Why is it cancelled?"}
        confirmLabel={asking === "reject" ? "Reject" : "Cancel Stock Entry"}
        closeLabel="Keep it"
        minLength={5}
        onClose={() => setAsking(null)}
        onConfirm={async (reason) => {
          const action = asking;
          await step(action, action === "reject" ? "Rejected" : "Cancelled", (d) => (action === "reject" ? `${d.number} went back to its maker.` : `${d.number} is cancelled${status === "submitted" ? ": its stock movements were reversed." : "."}`), { reason });
          setAsking(null);
        }}
      />
    </>
  );
}
