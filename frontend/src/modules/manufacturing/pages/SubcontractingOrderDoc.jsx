import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, IconButton, Input, Select, Text, Textarea } from "@chakra-ui/react";
import { FiArrowRight, FiTrash2 } from "react-icons/fi";
import apiClient from "../../../api/client";
import JobWorkQc from "../components/JobWorkQc";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useEditing } from "../components/JobSheetParts";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const words = (s) => String(s ?? "").replace(/_/g, " ");
const formOf = (o) => ({ qty: String(o.qty), rate: String(o.rate), transactionDate: String(o.transactionDate).slice(0, 10), scheduleDate: String(o.scheduleDate).slice(0, 10), note: o.note ?? "" });

/**
 * A Subcontracting Order (ERPNext's, owner 2026-12-02, no BOM): an outside step's order to its job worker. Its Service
 * Items row (the step's process, Qty, Rate, Amount; the job worker's bill stays in the accounts software), its Supplied
 * Items (what went: Supplied, Consumed, Returned, still at the job worker), its Send to Subcontractor challans and its
 * Subcontracting Receipts. Edit has its one next step on top, in ERPNext's order: Submit → Transfer Material (a draft
 * Send to Subcontractor) → submit that challan → Create Subcontracting Receipt → submit it. Close (the rest is not
 * coming), Re-open and Cancel in Status ▾
 */
export default function SubcontractingOrderDoc() {
  const { id } = useParams();
  const editing = useEditing();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("jobcardgenerate_update");
  const { doc: o, error: failed, reload } = useFlowDoc(`/subcontracting-order/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [asking, setAsking] = useState(null);
  const [qcOf, setQcOf] = useState(null);
  // What goes with the work (owner 2026-12-04): tools, store material, reference samples
  const [goes, setGoes] = useState([]);
  const [add, setAdd] = useState({ kind: "tool", toolId: "", itemId: "", name: "", quantity: "", note: "" });
  useEffect(() => { if (o) { setForm(formOf(o)); setGoes(o.goesWith ?? []); } }, [o]);
  const dirty = useMemo(() => !!(o && form && JSON.stringify(form) !== JSON.stringify(formOf(o))), [o, form]);
  if (failed) return <DocNotFound name="Subcontracting Order" backTo="/admin/manufacturing/subcontracting-order" backLabel="Back to Subcontracting Orders" error={failed} onRetry={reload} />;
  if (!o || !form) return <DocLoading name="Subcontracting Order" />;

  const draft = o.status === "draft";
  const live = ["open", "partial_material_transferred", "material_transferred", "partially_received", "completed"].includes(o.status);
  const changing = editing && mayWrite && draft;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = () => act(() => apiClient.put(`/subcontracting-order/${id}`, { ...form, qty: Number(form.qty), rate: form.rate === "" ? 0 : Number(form.rate) }), { title: "Saved", message: `${o.number} saved` }, "Not saved");
  const submit = () => act(() => apiClient.post(`/subcontracting-order/${id}/submit`, {}), { title: "Submitted", message: `${o.number} is open: Transfer Material sends the job's work` }, "Not submitted");
  const transfer = async () => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${id}/transfer`, {}), { title: "Send to Subcontractor", message: "A draft challan is made: check it and Submit to send" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/job-work/edit/${made.data._id}`);
  };
  const receive = async () => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${id}/receipt`, {}), { title: "Subcontracting Receipt", message: "A draft receipt is made: enter what came back and its QC, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/subcontracting-receipt/edit/${made.data._id}`);
  };
  const withReason = async (reason) => {
    const what = asking;
    await act(() => apiClient.post(`/subcontracting-order/${id}/${what}`, { reason }), { title: what === "close" ? "Closed" : "Cancelled", message: `${o.number} is ${what === "close" ? "closed" : "cancelled"}` }, what === "close" ? "Not closed" : "Not cancelled", { rethrow: true });
    setAsking(null);
  };
  const reopen = () => act(() => apiClient.post(`/subcontracting-order/${id}/reopen`, {}), { title: "Re-opened", message: `${o.number} is open again` }, "Not re-opened");

  const draftChallan = o.challans.find((c) => c.status === "draft");
  const draftReceipt = o.receipts.find((r) => r.status === "draft");
  // Received, waiting for its Quality check (owner 2026-12-04: the receipt counts; QC passes or rejects)
  const qcChallan = o.challans.find((c) => c.waitingQc > 0);
  // Rejected at QC, waiting for a decision (owner 2026-12-04): its Rejection Note
  const held = (o.heldRejections ?? [])[0] ?? null;
  const createNote = async (h) => {
    const made = await act(() => apiClient.post(`/rejection-note/from-inward/${idOf(h.challanId)}/${h.inwardNo}`, {}), { title: "Rejection Note", message: "A draft is made: decide rework, scrap or waste, then Submit" }, "Not made");
    if (made?.data) navigate(`/admin/manufacturing/rejection-note/edit/${made.data._id}`);
  };
  const leftToSend = Math.max(0, o.qty - o.onChallans);
  // Its one next step (ERPNext's order of the work)
  const primary = !mayWrite || !editing ? (!editing && mayWrite && o.status !== "cancelled" ? { label: "Edit", onClick: () => navigate(`/admin/manufacturing/subcontracting-order/edit/${id}`) } : undefined)
    : draft ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : { label: "Submit", onClick: submit, isLoading: busy })
      : !live ? undefined
        : qcChallan ? { label: `Quality check (${formatNumber(o.waitingQc)} ${o.uom})`, onClick: () => setQcOf(idOf(qcChallan)) }
        : held ? (held.noteId ? { label: `Open ${held.noteNumber}`, onClick: () => navigate(`/admin/manufacturing/rejection-note/edit/${idOf(held.noteId)}`) }
          : { label: "Create Rejection Note", onClick: () => createNote(held), isLoading: busy })
        : draftReceipt ? { label: `Open ${draftReceipt.number}`, onClick: () => navigate(`/admin/manufacturing/subcontracting-receipt/edit/${idOf(draftReceipt)}`) }
          : draftChallan ? { label: `Submit ${draftChallan.number}`, onClick: () => navigate(`/admin/manufacturing/job-work/edit/${idOf(draftChallan)}`) }
            : o.out > 0 ? { label: "Create Subcontracting Receipt", onClick: receive, isLoading: busy }
              : leftToSend > 0 && o.status !== "completed" ? { label: "Transfer Material", onClick: transfer, isLoading: busy } : undefined;
  const statusMenu = editing && mayWrite ? [
    { label: "Transfer Material", hidden: !live || leftToSend <= 0 || primary?.label === "Transfer Material", onClick: transfer },
    { label: "Create Subcontracting Receipt", hidden: !live || o.out <= 0 || primary?.label === "Create Subcontracting Receipt", onClick: receive },
    { label: "Close…", hidden: !live, onClick: () => setAsking("close") },
    { label: "Re-open", hidden: o.status !== "closed", onClick: reopen },
    { label: draft ? "Cancel draft…" : "Cancel…", danger: true, hidden: !["draft", "open"].includes(o.status), onClick: () => setAsking("cancel") },
  ] : [];
  const toolsStillOut = (o.toolsOut ?? []).length;
  const headline = o.status === "cancelled" ? { color: "red", text: `Cancelled${o.cancelReason ? `: ${o.cancelReason}` : ""}.` }
    : draft ? { color: "orange", text: "Draft: check the order below, then press Submit. After that, Transfer Material sends the work to the job worker." }
      : o.status === "closed" ? { color: "green", text: `Closed: ${formatNumber(o.received)} of ${formatNumber(o.qty)} ${o.uom} received; the rest is not coming.` }
        : o.status === "completed" ? { color: "green", text: `Completed: all ${formatNumber(o.qty)} ${o.uom} received (${formatNumber(o.accepted)} accepted${o.wasted ? `, ${formatNumber(o.wasted)} waste` : ""}).` }
          // Its next step only (its figures are in Progress below)
          : o.waitingQc > 0 ? { color: "purple", text: `${formatNumber(o.waitingQc)} ${o.uom} received from ${o.supplierName}, waiting for the Quality check.` }
          : o.waitingDecision > 0 ? { color: "orange", text: `${formatNumber(o.waitingDecision)} ${o.uom} rejected at QC, waiting for a decision: rework, scrap or waste.` }
          : toolsStillOut && o.received >= o.qty ? { color: "orange", text: `Everything is received, but ${toolsStillOut === 1 ? "a tool is" : `${toolsStillOut} tools are`} still at ${o.supplierName} (${o.toolsOut.map((t) => t.code).join(", ")}): mark ${toolsStillOut === 1 ? "it" : "them"} Returned below to complete the order.` }
          : o.out > 0 ? { color: "blue", text: `With ${o.supplierName} now. When it comes back: Create Subcontracting Receipt.` }
            : leftToSend > 0 ? { color: "blue", text: "Submitted: Transfer Material sends the work to the job worker." }
              : { color: "blue", text: `${o.statusLabel}.` };
  const mayGoWith = editing && mayWrite && !["completed", "closed", "cancelled"].includes(o.status);
  const goesDirty = JSON.stringify(goes) !== JSON.stringify(o.goesWith ?? []);
  const KIND_WORDS = { tool: "Tool", inventory: "Inventory", reference: "Reference sample" };
  const addLine = () => {
    const tool = o.goesWithOptions.tools.find((t) => idOf(t) === add.toolId);
    const item = o.goesWithOptions.items.find((i) => idOf(i) === add.itemId);
    const line = add.kind === "tool" ? { kind: "tool", toolId: add.toolId, name: tool ? `${tool.code} · ${tool.name}` : "", quantity: Number(add.quantity) || 1, uom: "Nos", note: add.note.trim() || null }
      : add.kind === "inventory" ? { kind: "inventory", itemId: add.itemId, name: item?.name ?? "", quantity: Number(add.quantity) || null, uom: item?.uom ?? "", note: add.note.trim() || null }
        : { kind: "reference", name: add.name.trim(), quantity: Number(add.quantity) || 1, uom: "Nos", note: add.note.trim() || null };
    setGoes((g) => [...g, line]);
    setAdd((a) => ({ ...a, toolId: "", itemId: "", name: "", quantity: "", note: "" }));
  };
  const addReady = add.kind === "tool" ? !!add.toolId : add.kind === "inventory" ? !!add.itemId && Number(add.quantity) > 0 : !!add.name.trim();
  const saveGoes = () => act(() => apiClient.put(`/subcontracting-order/${id}/goes-with`, { lines: goes }), { title: "Saved", message: `${o.number}: what goes with it is saved` }, "Not saved");
  // A tool of the order still at the job worker (owner 2026-12-04): said on its line, with its Returned
  const outOf = (g) => (o.toolsOut ?? []).find((t) => idOf(t) === idOf(g.toolId) || idOf(t) === g.toolId);
  const toolBack = (t) => act(() => apiClient.post(`/subcontracting-order/${id}/tools-returned`, { toolIds: [idOf(t)] }), { title: "Tool returned", message: `${t.code} is back from ${o.supplierName}` }, "Not marked");
  const b4 = o.before;
  const box = (k, testId, props = {}) => <Input size="sm" value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={testId} {...props} />;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${o.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={o.number} indicator={<span data-testid="sco-status"><IndicatorPill type="subcontractingOrder" doc={o} /></span>}
        subtitle={`${o.supplierName} · ${o.service} · ${o.jobNumber}`}
        primary={primary}
        secondary={changing && dirty ? [{ label: "Undo changes", onClick: () => setForm(formOf(o)) }] : []}
        menus={statusMenu.some((x) => !x.hidden) ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="sco-headline">{headline.text}</ErpHeadline></ErpCard>
          {/* Owner 2026-12-03 ("why this much", "remove those tables"): the order in one block and its progress once
              submitted; no tables. Its Operation Card, Work Order, challans and receipts are on the right */}
          {/* Owner 2026-12-04: first what the order is for: the product, the process, and where its quantity comes from */}
          <ErpCard mb={4}>
            <ErpSection title="Order details">
              <Flex gap={6} wrap="wrap" mb={4} data-testid="sco-what">
                <Box flex="2 1 18rem" minW={0}>
                  <Text fontSize="xs" color="fg.subtle">Product</Text>
                  {(o.products ?? []).map((p) => (
                    <Box key={`${p.productName}-${p.sobNumber}`}>
                      <Text fontSize="md" fontWeight="600" color="fg.heading">{p.productName}</Text>
                      <Text fontSize="xs" color="fg.subtle">{[p.clientName, p.sobNumber, o.jobNumber].filter(Boolean).join(" · ")}</Text>
                    </Box>
                  ))}
                </Box>
                <Box flex="1 1 10rem">
                  <Text fontSize="xs" color="fg.subtle">Process sent outside</Text>
                  <Text fontSize="md" fontWeight="600" color="fg.heading">{o.step ? `Step ${o.step.seq} · ${o.step.label}` : o.service}</Text>
                  <Text fontSize="xs" color="fg.subtle">{o.opcNumber}</Text>
                </Box>
                <Box flex="1 1 10rem">
                  <Text fontSize="xs" color="fg.subtle">Job worker</Text>
                  <Text fontSize="md" fontWeight="600" color="fg.heading" data-testid="sco-job-worker">{o.supplierName}</Text>
                  {o.gstin && <Text fontSize="xs" color="fg.subtle">{o.gstin}</Text>}
                </Box>
              </Flex>
              {/* The chain: the step before (took, good, waste) → what this order sends */}
              {b4 && (
                <Flex align="stretch" gap={3} wrap={{ base: "wrap", md: "nowrap" }} data-testid="sco-chain">
                  <Box flex="1" border="1px solid" borderColor="border.default" borderRadius="md" px={3} py={2.5}>
                    <Text fontSize="xs" color="fg.subtle">{b4.number ? `Step before · ${b4.number}` : "Comes from"}</Text>
                    <Text fontSize="sm" fontWeight="600" color="fg.heading">{b4.label}</Text>
                    {b4.taken !== null ? (
                      <Text fontSize="sm" mt={1}>
                        {`Input ${formatNumber(b4.taken)} ${String(b4.unit ?? "").toLowerCase()} → `}
                        <Text as="span" fontWeight="700" color="indicator.green.fg">{`${formatNumber(b4.good)} good`}</Text>
                        {`, `}
                        <Text as="span" fontWeight="600" color={b4.waste > 0 ? "indicator.orange.fg" : "fg.subtle"}>{`${formatNumber(b4.waste)} waste`}</Text>
                      </Text>
                    ) : <Text fontSize="sm" mt={1}>{`${formatNumber(b4.gave)} ${String(b4.unitOut ?? "").toLowerCase()} issued`}</Text>}
                    {!b4.complete && <Text fontSize="xs" color="indicator.orange.fg">Not complete yet: more may come</Text>}
                  </Box>
                  <Flex align="center" color="fg.subtle" display={{ base: "none", md: "flex" }}><Box as={FiArrowRight} boxSize="20px" /></Flex>
                  <Box flex="1" border="1px solid" borderColor="brand.300" bg="brand.50" borderRadius="md" px={3} py={2.5}>
                    <Text fontSize="xs" color="fg.subtle">{`This order · ${o.service}`}</Text>
                    <Text fontSize="xl" fontWeight="700" color="fg.heading" lineHeight="1.2" data-testid="sco-sends">{`${formatNumber(changing ? Number(form.qty) || 0 : o.qty)} ${String(o.uom ?? "").toLowerCase()}`}</Text>
                    <Text fontSize="xs" color="fg.subtle">{`sent to ${o.supplierName}${b4.gave ? ` (of the ${formatNumber(b4.gave)} it gave)` : ""}`}</Text>
                  </Box>
                </Flex>
              )}
            </ErpSection>
          </ErpCard>
          <ErpCard>
            <ErpSection title="Order">
              <ErpFields columns={[
                [
                  { label: `Qty (${o.uom})`, value: changing ? box("qty", "sco-qty", { type: "number", min: 0, w: "9rem" }) : formatNumber(o.qty) },
                  { label: "Rate a piece", value: changing ? box("rate", "sco-rate", { type: "number", min: 0, w: "9rem" }) : formatMoney(o.rate) },
                  { label: "Amount", value: <span data-testid="sco-amount">{formatMoney(changing ? Math.round((Number(form.qty) || 0) * (Number(form.rate) || 0) * 100) / 100 : o.amount)}</span> },
                ],
                [
                  { label: "Date", value: changing ? box("transactionDate", "sco-date", { type: "date", w: "11rem" }) : formatDate(o.transactionDate) },
                  { label: "Required By", value: changing ? box("scheduleDate", "sco-required-by", { type: "date", w: "11rem" }) : formatDate(o.scheduleDate) },
                  { label: "Note", value: changing ? <Textarea size="sm" rows={2} value={form.note} onChange={(e) => set("note", e.target.value)} /> : o.note },
                ],
              ]} />
            </ErpSection>
            {!draft && o.status !== "cancelled" && (
              <ErpSection title="Progress">
                <Flex gap={3} wrap="wrap" data-testid="sco-progress">
                  {[["Sent", o.sent], ["At the job worker", o.out], ["Waiting for QC", o.waitingQc ?? 0], ["Passed", o.accepted], ["Rejected, to decide", o.waitingDecision ?? 0], ["Waste", o.wasted], ["Done %", `${formatNumber(o.perReceived)}%`]].map(([k, v]) => (
                    <Box key={k} flex="1 1 9rem" border="1px solid" borderColor="border.default" borderRadius="md" px={3} py={2}>
                      <Text fontSize="xs" color="fg.subtle">{k}</Text>
                      <Text fontSize="lg" fontWeight="700" color="fg.heading">{typeof v === "number" ? `${formatNumber(v)} ${o.uom}` : v}</Text>
                    </Box>
                  ))}
                </Flex>
              </ErpSection>
            )}
          </ErpCard>
          {/* What goes with the work besides the sheets (owner 2026-12-04): the die or block, store material, a reference sample */}
          {(mayGoWith || goes.length > 0) && (
            <ErpCard mt={4}>
              <ErpSection title="Goes with the order">
                <Box data-testid="sco-goes-with">
                  <Text fontSize="xs" color="fg.subtle" mb={2}>Tools (the product's die or block), store material and reference samples sent to the job worker with the work.</Text>
                  {goes.length === 0 && <Text fontSize="sm" color="fg.subtle" mb={3}>Nothing added yet.</Text>}
                  {goes.map((g, i) => (
                    <Flex key={i} align="center" gap={3} py={2} borderBottom="1px solid" borderColor="gray.100" data-testid={`sco-goes-${g.kind}`}>
                      <Text fontSize="xs" fontWeight="600" px={2} py="2px" borderRadius="full" flexShrink={0}
                        bg={`indicator.${g.kind === "tool" ? "purple" : g.kind === "inventory" ? "blue" : "green"}.bg`} color={`indicator.${g.kind === "tool" ? "purple" : g.kind === "inventory" ? "blue" : "green"}.fg`}>{KIND_WORDS[g.kind]}</Text>
                      <Box flex="1" minW={0}>
                        <Text fontSize="sm" fontWeight="500" noOfLines={1}>{g.name}</Text>
                        {g.note && <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{g.note}</Text>}
                      </Box>
                      {g.kind === "tool" && outOf(g) && (
                        <Flex align="center" gap={2} flexShrink={0} data-testid="sco-tool-out">
                          <Text fontSize="xs" fontWeight="600" color="indicator.orange.fg">{`At ${o.supplierName} since ${formatDate(outOf(g).since)}`}</Text>
                          {editing && mayWrite && <Button size="xs" variant="outline" onClick={() => toolBack(outOf(g))} isLoading={busy}>Returned</Button>}
                        </Flex>
                      )}
                      <Text fontSize="sm" whiteSpace="nowrap">{g.quantity ? `${formatNumber(g.quantity)} ${g.uom ?? ""}` : ""}</Text>
                      {mayGoWith && !(g.kind === "tool" && outOf(g)) && <IconButton size="xs" variant="ghost" colorScheme="red" aria-label={`Remove ${g.name}`} icon={<FiTrash2 />} onClick={() => setGoes((x) => x.filter((_, j) => j !== i))} />}
                    </Flex>
                  ))}
                  {mayGoWith && (
                    <Flex mt={3} gap={2} wrap="wrap" align="center" data-testid="sco-goes-add">
                      <Select size="sm" w="11rem" value={add.kind} onChange={(e) => setAdd((a) => ({ ...a, kind: e.target.value }))} aria-label="What goes">
                        <option value="tool">Tool</option>
                        <option value="inventory">Inventory</option>
                        <option value="reference">Reference sample</option>
                      </Select>
                      {add.kind === "tool" && (
                        <Select size="sm" flex="1 1 16rem" placeholder="Choose the tool" value={add.toolId} onChange={(e) => setAdd((a) => ({ ...a, toolId: e.target.value }))} aria-label="Tool">
                          {o.goesWithOptions.tools.map((t) => <option key={idOf(t)} value={idOf(t)}>{`${words(t.kind)} · ${t.code} · ${t.name}`}</option>)}
                        </Select>
                      )}
                      {add.kind === "inventory" && (
                        <Select size="sm" flex="1 1 16rem" placeholder="Choose the item" value={add.itemId} onChange={(e) => setAdd((a) => ({ ...a, itemId: e.target.value }))} aria-label="Item">
                          {o.goesWithOptions.items.map((it) => <option key={idOf(it)} value={idOf(it)}>{`${it.name} (${it.uom})`}</option>)}
                        </Select>
                      )}
                      {add.kind === "reference" && <Input size="sm" flex="1 1 16rem" placeholder="What it is (e.g. approved printed sample)" value={add.name} onChange={(e) => setAdd((a) => ({ ...a, name: e.target.value }))} aria-label="Reference" />}
                      <Input size="sm" w="6.5rem" type="number" min={0} placeholder="Qty" value={add.quantity} onChange={(e) => setAdd((a) => ({ ...a, quantity: e.target.value }))} aria-label="Quantity" />
                      <Input size="sm" flex="1 1 10rem" placeholder="Note (optional)" value={add.note} onChange={(e) => setAdd((a) => ({ ...a, note: e.target.value }))} aria-label="Note" />
                      <Button size="sm" variant="outline" onClick={addLine} isDisabled={!addReady} data-testid="sco-goes-add-btn">Add</Button>
                      {goesDirty && <Button size="sm" variant="primary" onClick={saveGoes} isLoading={busy} data-testid="sco-goes-save">Save</Button>}
                    </Flex>
                  )}
                </Box>
              </ErpSection>
            </ErpCard>
          )}
          <ErpCard mt={4}><DocTimeline docId={id} testId="sco-activity" /></ErpCard>
        </Box>
        <ErpSidebar side="right" testId="sco-connections" groups={[
          { label: "Operation Card", items: [{ key: "opc", label: o.opcNumber, sub: o.service, to: `/admin/manufacturing/operation-cards/${idOf(o.opcId)}` }] },
          { label: "Work Order", items: [{ key: "job", label: o.jobNumber, to: `/admin/manufacturing/jobs/${idOf(o.cardId)}` }] },
          { label: "Rejection Note", items: (o.rejectionNotes ?? []).map((n) => ({ key: idOf(n), label: n.number, sub: words(n.status), to: `/admin/manufacturing/rejection-note/${idOf(n)}` })) },
          { label: "Send to Subcontractor", items: o.challans.map((c) => ({ key: idOf(c), label: c.number, sub: words(c.status), to: `/admin/manufacturing/job-work/${idOf(c)}` })) },
          { label: "Subcontracting Receipt", items: o.receipts.map((r) => ({ key: idOf(r), label: r.number, sub: words(r.status), to: `/admin/manufacturing/subcontracting-receipt/${idOf(r)}` })) },
        ]} />
      </Flex>
      <JobWorkQc challanId={qcOf} onClose={() => setQcOf(null)} onDone={reload} />
      <ReasonDialog isOpen={!!asking} title={asking === "close" ? `Close ${o.number}?` : `Cancel ${o.number}?`}
        prompt={asking === "close" ? "The rest of the order is not coming: no more is sent or received on it (Re-open brings it back)." : "Nothing went on it: its draft challans are cancelled with it."}
        placeholder="Why" confirmLabel={asking === "close" ? "Close it" : "Cancel it"} colorScheme="red" closeLabel="Keep it" onConfirm={withReason} onClose={() => setAsking(null)} />
    </Box>
  );
}
