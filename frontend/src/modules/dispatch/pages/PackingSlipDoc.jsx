import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Input, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useEditing } from "../../manufacturing/components/JobSheetParts";

const numberOr = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
/** The draft as the form holds it (text in the boxes) */
const formOf = (s) => ({
  fromCaseNo: String(s.fromCaseNo ?? ""), toCaseNo: String(s.toCaseNo ?? ""), grossWeightPkg: s.grossWeightPkg && s.grossWeightPkg !== s.netWeightPkg ? String(s.grossWeightPkg) : "",
  items: s.items.map((x) => ({ lineId: x.lineId, productName: x.productName, orderNo: x.orderNo, batchNo: x.batchNo, dispatchQty: x.dispatchQty, qty: String(x.qty), netWeight: x.netWeight === null ? "" : String(x.netWeight), description: x.description ?? "" })),
});

/**
 * A Packing Slip (ERPNext: Packing Slip, owner 2026-12-02): a dispatch's packages From Package No. to To Package No.,
 * each line packed and how many, the Net Weight (net weight per piece × qty) and the Gross Weight in kg. View reads it;
 * Edit (/packing-slip/edit/:id) changes a draft in place: package numbers, Gross Weight, each item's Qty, Net Weight and
 * Description, a row taken off; its one next step on top (Save while changed, else Submit). Cancel with a reason in
 * Status ▾. ERPNext's checks are the server's (package numbers in use, more than left to pack)
 */
export default function PackingSlipDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const { doc: s, error: failed, reload } = useFlowDoc(`/packing-slip/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  useEffect(() => { if (s) setForm(formOf(s)); }, [s]);
  const dirty = useMemo(() => !!(s && form && JSON.stringify(form) !== JSON.stringify(formOf(s))), [s, form]);
  if (failed) return <DocNotFound name="Packing Slip" backTo="/admin/dispatch/packing-slip" backLabel="Back to Packing Slips" error={failed} onRetry={reload} />;
  if (!s || !form) return <DocLoading name="Packing Slip" />;

  const draft = s.status === "draft";
  const cancelled = s.status === "cancelled";
  const changing = editing && mayWrite && draft;
  const setItem = (i, patch) => setForm((f) => ({ ...f, items: f.items.map((x, k) => (k === i ? { ...x, ...patch } : x)) }));
  const body = () => ({
    fromCaseNo: numberOr(form.fromCaseNo), toCaseNo: numberOr(form.toCaseNo), grossWeightPkg: numberOr(form.grossWeightPkg),
    items: form.items.map((x) => ({ lineId: x.lineId, qty: numberOr(x.qty), netWeight: numberOr(x.netWeight), description: x.description || null })),
  });
  const save = () => act(() => apiClient.put(`/packing-slip/${id}`, body()), { title: "Saved", message: `${s.number}: packages and items saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/packing-slip/${id}/submit`, {}), { title: "Submitted", message: `${s.number} is submitted: its quantities count as packed on ${s.dispatch.number}` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/packing-slip/${id}/cancel`, { reason }), { title: "Cancelled", message: `${s.number} is cancelled${s.status === "submitted" ? ": its quantities are packed no more" : ""}` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  // Net Weight as it will be: each item's net weight × qty (ERPNext: calculate_net_total_pkg)
  const netNow = changing ? Math.round(form.items.reduce((t, x) => t + (Number(x.netWeight) || 0) * (Number(x.qty) || 0), 0) * 1000) / 1000 : s.netWeightPkg;
  const dispatchLink = <Link as={RouterLink} to="/admin/dispatch" state={{ search: s.dispatch.challanNo || s.dispatch.number }} color="fg.link">{s.dispatch.number}</Link>;
  const headline = cancelled ? { color: "red", text: `Cancelled${s.cancelReason ? `: ${s.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: `Draft: ${formatNumber(s.totalQty)} pieces of ${s.dispatch.number} in package${s.packages > 1 ? `s ${s.fromCaseNo} to ${s.toCaseNo}` : ` ${s.fromCaseNo}`}. Submit counts them as packed.` }
      : { color: "blue", text: `Submitted${s.submittedAt ? ` ${formatDate(s.submittedAt)}` : ""}: ${formatNumber(s.totalQty)} pieces of ${s.dispatch.number} packed in package${s.packages > 1 ? `s ${s.fromCaseNo} to ${s.toCaseNo}` : ` ${s.fromCaseNo}`}.` };
  const box = (value, onChange, testId, w = "7rem") => <Input size="sm" type="number" min={0} w={w} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} />;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${s.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={s.number} indicator={<span data-testid="pac-status"><IndicatorPill type="packingSlip" doc={s} /></span>}
        subtitle={`${s.dispatch.clientName} · ${s.dispatch.number}${s.dispatch.challanNo ? ` · challan ${s.dispatch.challanNo}` : ""}`}
        primary={changing ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : { label: "Submit", onClick: submit, isLoading: busy }) : undefined}
        secondary={[
          ...(!editing && mayWrite && draft ? [{ label: "Edit", onClick: () => navigate(`/admin/dispatch/packing-slip/edit/${id}`) }] : []),
          ...(changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(s)) }] : []),
        ]}
        menus={editing && mayWrite && !cancelled ? [{ label: "Status", items: [{ label: draft ? "Cancel draft…" : "Cancel Packing Slip…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="pac-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="Packing Slip">
              <ErpFields columns={[
                [
                  { label: "Dispatch", value: dispatchLink },
                  { label: "Customer", value: s.dispatch.clientName },
                  { label: "Challan No", value: s.dispatch.challanNo },
                ],
                [
                  { label: "From Package No.", value: changing ? box(form.fromCaseNo, (v) => setForm((f) => ({ ...f, fromCaseNo: v })), "pac-from") : s.fromCaseNo },
                  { label: "To Package No.", value: changing ? box(form.toCaseNo, (v) => setForm((f) => ({ ...f, toCaseNo: v })), "pac-to") : s.toCaseNo },
                  { label: "Packages", value: <span data-testid="pac-packages">{changing ? Math.max(0, (Number(form.toCaseNo) || Number(form.fromCaseNo) || 0) - (Number(form.fromCaseNo) || 0) + 1) : s.packages}</span> },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Items">
              <ErpGrid testId="pac-items" rows={form.items.map((x, i) => ({ ...x, i }))} rowKey={(x) => x.lineId} empty="No items" columns={[
                { key: "item", label: "Item", render: (x) => <><Text fontSize="sm">{x.productName}</Text><Text fontSize="xs" color="fg.subtle">{`${x.orderNo ?? ""}${x.batchNo ? ` · batch ${x.batchNo}` : ""}`}</Text></> },
                { key: "dispatchQty", label: "Dispatch Qty", isNumeric: true, render: (x) => formatNumber(x.dispatchQty ?? 0) },
                { key: "qty", label: "Quantity (PCS)", isNumeric: true, render: (x) => (changing ? box(x.qty, (v) => setItem(x.i, { qty: v }), `pac-qty-${x.i + 1}`) : formatNumber(Number(x.qty))) },
                { key: "netWeight", label: "Net Weight (Kg per piece)", isNumeric: true, render: (x) => (changing ? box(x.netWeight, (v) => setItem(x.i, { netWeight: v }), `pac-net-${x.i + 1}`) : x.netWeight === "" ? "" : formatNumber(Number(x.netWeight))) },
                { key: "description", label: "Description", render: (x) => (changing ? <Input size="sm" value={x.description} onChange={(e) => setItem(x.i, { description: e.target.value })} data-testid={`pac-desc-${x.i + 1}`} /> : x.description) },
                ...(changing && form.items.length > 1 ? [{ key: "remove", label: "", render: (x) => <Text as="button" type="button" fontSize="xs" color="indicator.red.fg" onClick={() => setForm((f) => ({ ...f, items: f.items.filter((_, k) => k !== x.i) }))} data-testid={`pac-remove-${x.i + 1}`}>Remove</Text> }] : []),
              ]} />
            </ErpSection>
            <ErpSection title="Package Weight Details">
              <ErpFields columns={[
                [{ label: "Net Weight (Kg)", value: <span data-testid="pac-net">{formatNumber(netNow)}</span> }],
                [{ label: "Gross Weight (Kg)", value: changing ? <Box><Input size="sm" type="number" min={0} w="9rem" value={form.grossWeightPkg} placeholder={String(netNow)} onChange={(e) => setForm((f) => ({ ...f, grossWeightPkg: e.target.value }))} data-testid="pac-gross" /><Text fontSize="xs" color="fg.subtle" mt={1}>Left empty: the Net Weight</Text></Box> : formatNumber(s.grossWeightPkg) }],
              ]} />
            </ErpSection>
          </ErpCard>
          <ErpCard mt={4}><DocTimeline docId={id} testId="pac-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="pac-connections" groups={[
          { label: "Dispatch", items: [{ key: s.dispatch.id, label: s.dispatch.number, sub: s.dispatch.challanNo ? `challan ${s.dispatch.challanNo}` : String(s.dispatch.status ?? ""), to: "/admin/dispatch", state: { search: s.dispatch.challanNo || s.dispatch.number } }] },
        ]} />
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${s.number}?`} prompt={draft ? "The draft is cancelled." : "Its quantities are packed no more: a new slip can pack them again."}
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
