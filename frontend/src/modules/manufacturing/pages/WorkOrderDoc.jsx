import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { expectedMore, expectedWords } from "../components/Expected";
import { asksOf, manySamples, markWords, pointEmpty, pointFails } from "../qcPoints";
import { Box, FormControl, HStack, Link, Select, SimpleGrid, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { printLabels } from "../../../shared/scan/printLabels";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { usePermission } from "../../../hooks/usePermission";
import { StatusBadge } from "../../../shared/list/StatusParts";
import JobDetails from "../components/JobDetails";
import JobTimes from "../components/JobTimes";
import JobTypeBadge from "../components/JobTypeBadge";
import { JobWholeButton } from "../components/JobWhole";
import PrintJob from "../components/PrintJob";
import { LINE_TABS, PRIORITY_WORDS, STEP_PAGES, WO_TABS } from "../woWords";
import { dayIn } from "../../../utils/companyTime";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
/** A sample job and the customer's word on it (owner 2027-01-01) */
const sampleWords = (s) => (s.result ? `${s.result === "approved" ? "Approved" : "Changes asked"} by ${s.by}, ${formatDate(s.on)}` : "Waits for the customer");

/**
 * One Work Order (manufacturing step 2; the 40-page PDF "Job sheet to shop floor", pages 4, 19): the job it makes, its
 * dates (the material need-by date proposed as due less the standard production days; another date asks its reason),
 * its process orders (machine, shift and operator come at scheduling), its one MR with every material line and each
 * line's status only (no stock figures: procurement decides on the MR's Review), and the tools the job needs from
 * Process Approval. One button sends it on: Send MR to procurement (Make MR again when the last was cancelled), then
 * Ready to schedule once its MR is approved (owner 2026-12-24), then the Shop Floor board, where each operation is placed,
 * released on its own card (its checks on hover) and its material asked from the store; then Open Shop Floor (each
 * operation's state links to its page there; its issue slips are linked here)
 */
export default function WorkOrderDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [wo, setWo] = useState(null);
  const [edit, setEdit] = useState({ needBy: "", needByReason: "", priority: "normal", notes: "" });
  const [cancelAsk, setCancelAsk] = useState(false);
  // The job's details, passed on from its Job Plan (owner 2026-12-26)
  const [job, setJob] = useState(null);
  // Step 13 (PDF pages 26, 37): its finished goods, their Final QC, the reconciliation, Complete and Close
  const [fin, setFin] = useState(null);
  const [finAsk, setFinAsk] = useState(null);
  const [recv, setRecv] = useState({ quantity: "", postingDate: "", orders: {} });
  const [qcLines, setQcLines] = useState({});
  // Short by QC's scrap (owner 2026-12-26): made up (a make-up work order) or closed short with a reason
  const [mu, setMu] = useState({ pieces: "", reason: "" });
  const [ans, setAns] = useState({ result: "", by: "", on: "" });

  const take = useCallback((w) => {
    setWo(w);
    setEdit({ needBy: w.needBy || "", needByReason: w.needByReason || "", priority: w.priority || "normal", notes: w.notes || "" });
  }, []);
  const load = useCallback(() => apiClient.get(`/work-order/${id}`).then((res) => take(res.data)).catch(() => setWo(false)), [id, take]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { setJob(null); apiClient.get(`/work-order/${id}/details`).then((res) => setJob(res.data)).catch(() => setJob(null)); }, [id]);
  const ends = ["running", "completed", "closed"].includes(wo?.status);
  const loadFin = useCallback(() => apiClient.get(`/work-order/${id}/completion`).then((res) => setFin(res.data)).catch(() => setFin(null)), [id]);
  // (Released too: with material issued to it, it may be stopped)
  const mayStop = ends || wo?.status === "released";
  useEffect(() => { if (mayStop) loadFin(); }, [mayStop, loadFin]);

  const created = wo?.status === "created";
  const mayChange = created && hasPermission("jobcardgenerate_update");
  // The priority alone until it is made: a customer calls when the job is on its way
  const mayPriority = ["created", "material_pending", "ready_to_schedule", "released", "running"].includes(wo?.status) && hasPermission("jobcardgenerate_update");
  const dirty = useMemo(() => !!wo && (edit.needBy !== (wo.needBy || "") || edit.needByReason !== (wo.needByReason || "") || edit.priority !== wo.priority || edit.notes !== (wo.notes || "")), [wo, edit]);

  if (wo === false) return <Text p={4} fontSize="sm">This Work Order could not be read.</Text>;
  if (!wo) return <Skeleton h="200px" m={4} />;

  const otherDate = edit.needBy && edit.needBy !== wo.needByProposed;
  const save = async () => {
    const res = await act(() => apiClient.put(`/work-order/${id}`, mayChange ? { needBy: edit.needBy, needByReason: otherDate ? edit.needByReason : null, priority: edit.priority, notes: edit.notes } : { priority: edit.priority }), `${wo.number} saved`, "Not saved");
    if (res?.data) take(res.data);
  };
  const sendMr = async () => {
    const res = await act(() => apiClient.post(`/work-order/${id}/send-mr`, {}), "MR sent to procurement", "MR not sent");
    if (res?.data) take(res.data);
  };
  const markReady = async () => {
    const res = await act(() => apiClient.post(`/work-order/${id}/ready`, {}), `${wo.number} is ready to schedule`, "Not made ready");
    if (res?.data) take(res.data);
  };
  const makeMr = async () => {
    const res = await act(() => apiClient.post(`/work-order/${id}/make-mr`, {}), "MR made", "MR not made");
    if (res?.data) take(res.data);
  };
  // A finished goods action: its refusal shown in its dialog; the page and its end read again after it
  const finish = async (path, body, done) => {
    await act(() => apiClient.post(`/work-order/${id}/${path}`, body), done, "Not done", { rethrow: true });
    setFinAsk(null);
    await Promise.all([load(), loadFin()]);
  };
  const may = (right) => (hasPermission(right) ? "" : "You do not have the right to do this");
  const receiveWhy = fin ? fin.receiveWhy || may("workOrder_complete") : "";
  const completeWhy = fin ? fin.completeWhy || may("workOrder_complete") : "";
  const closeWhy = fin ? fin.closeWhy || may("workOrder_complete") : "";
  // One sales order short is short, whatever the others made extra
  const finShort = !!fin && (fin.orders ? fin.orders.some((o) => o.short > 0) : fin.received < fin.target);
  // Received per sales order once they go by themselves
  const recvTotal = (fin?.orders || []).reduce((t, o) => t + (Number(recv.orders[o.orderId]) || 0), 0);
  const recvOver = (fin?.orders || []).find((o) => !Number.isInteger(Number(recv.orders[o.orderId] || 0)) || Number(recv.orders[o.orderId] || 0) < 0 || Number(recv.orders[o.orderId] || 0) > o.available);
  const recvWhy = recvOver ? `${recvOver.sobNumber}: 0 to ${n(recvOver.available)}` : recvTotal > 0 ? "" : "Give the pieces received";
  const qcOf = (r) => qcLines[r.id] || {};
  const reached = (wo.steps || []).findIndex((s) => s.status === wo.status);
  // Released or running: each operation where it stands on the shop floor, and its material issue
  const onFloor = wo.status === "released" || wo.status === "running";
  const mrDraft = wo.mr && (wo.mr.status === "draft" || wo.mr.status === "rejected");
  const sendWhy = dirty ? "Save the changes first" : !hasPermission("jobcardgenerate_update") ? "You do not have the right to change a Work Order" : "";

  return (
    <Box data-testid="work-order-doc">
      <Helmet><title>{`${wo.number} | Parthoffset`}</title></Helmet>
      <FormLayout>
        {/* Where the work order stands in its flow (PDF page 4) */}
        <HStack spacing={1} flexWrap="wrap" mb={2} data-testid="wo-status-bar">
          {(wo.steps || []).map((s, i) => (
            <Text key={s.status} as="span" fontSize="0.7rem" px={2} py="1px" borderRadius="full" borderWidth="1px"
              borderColor={i === reached ? "blue.500" : "gray.300"} bg={i === reached ? "blue.500" : i < reached ? "blue.50" : "white"} color={i === reached ? "white" : i < reached ? "blue.700" : "gray.500"}>
              {s.label}
            </Text>
          ))}
        </HStack>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Work Order</CustomFormLabel><HStack><CustomInput value={wo.number} isReadOnly /><Box flexShrink={0}><StatusBadge tabs={WO_TABS} status={wo.status} label={wo.stopped ? "Stopped" : undefined} /></Box></HStack></FormControl>
            {wo.stopped && <FormControl><CustomFormLabel>Why stopped</CustomFormLabel><CustomInput value={[wo.stopped.reason, wo.stopped.note].filter(Boolean).join(": ")} title={[wo.stopped.reason, wo.stopped.note].filter(Boolean).join(": ")} isReadOnly aria-label="Why stopped" /></FormControl>}
            {wo.stopped?.scrap?.length > 0 && <FormControl><CustomFormLabel>Scrapped with it</CustomFormLabel><CustomInput value={wo.stopped.scrap.map((s) => `${n(s.quantity)} ${s.unit} after ${s.label}`).join(", ")} isReadOnly aria-label="Scrapped with it" /></FormControl>}
            <FormControl><CustomFormLabel>Job Plan</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/job-plan/view/${wo.jobPlanId}`)} data-testid="wo-job-plan">{wo.jobPlanNumber}</Link></FormControl>
            <FormControl><CustomFormLabel>Job Sheet</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/job-sheet-preparation/update/${wo.jobSheetId}`)}>{wo.jobSheetNumber} (revision {wo.sheetRevision})</Link></FormControl>
            <FormControl><CustomFormLabel>Order</CustomFormLabel><CustomInput value={(wo.orders || []).length > 1 ? `${wo.orders.length} sales orders` : wo.orderNumber || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Customer</CustomFormLabel><CustomInput value={wo.clientName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Job</CustomFormLabel><Box pt={1} data-testid="wo-job-type"><JobTypeBadge word={job?.jobTypeWord} /></Box></FormControl>
            <FormControl><CustomFormLabel>Paper</CustomFormLabel><CustomInput value={job ? [job.paper.name, job.sheetSizeIn && `${job.sheetSizeIn} inch`].filter(Boolean).join(", ") : "-"} isReadOnly /></FormControl>
            {[["Paper cut", "paperCutWords"], ["Paper sheets", "paperSheets"], ["Extra sheets", "extraSheets"], ["Total job sheets", "printingSheets"], ["Trim waste", "trimWaste"]].map(([label, k]) => (
              <FormControl key={k}><CustomFormLabel>{label}</CustomFormLabel><CustomInput value={job?.plan ? (k === "trimWaste" ? job.plan[k] || "-" : n(job.plan[k])) : "-"} isReadOnly aria-label={label} /></FormControl>
            ))}
            <FormControl><CustomFormLabel>Product</CustomFormLabel><CustomInput value={wo.productName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>To make (pcs)</CustomFormLabel><CustomInput value={n(wo.targetQty)} isReadOnly /></FormControl>
            {wo.makeUpOf && <FormControl><CustomFormLabel>{wo.sample ? "Sample of" : "Make-up of"}</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf(wo.makeUpOf)}`)} data-testid="wo-make-up-of">{wo.makeUpOf.number}</Link></FormControl>}
            {wo.sample && <FormControl><CustomFormLabel>Customer&apos;s word</CustomFormLabel><CustomInput value={sampleWords(wo.sample)} title={wo.sample.note || ""} isReadOnly data-testid="wo-sample-word" /></FormControl>}
            {(wo.samples || []).map((s) => (
              <FormControl key={idOf(s)}><CustomFormLabel>Sample</CustomFormLabel>
                <Tooltip label={s.note || ""} isDisabled={!s.note} hasArrow><Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf(s)}`)} data-testid={`wo-sample-${s.number}`}>{`${s.number}, ${n(s.targetQty)} pcs: ${sampleWords(s)}`}</Link></Tooltip></FormControl>
            ))}
            <FormControl><CustomFormLabel>Due</CustomFormLabel><CustomInput value={formatDate(wo.dueDate)} isReadOnly /></FormControl>
            <FormControl>
              <Tooltip label={`Proposed: ${wo.needByHow}`} hasArrow><span><CustomFormLabel>Material needed by</CustomFormLabel></span></Tooltip>
              <CustomInput type="date" value={edit.needBy} max={wo.dueDate} isReadOnly={!mayChange} onChange={(e) => setEdit((x) => ({ ...x, needBy: e.target.value }))} data-testid="wo-need-by" aria-label="Material needed by" />
            </FormControl>
            <FormControl><CustomFormLabel>Priority</CustomFormLabel>
              {mayPriority ? (
                <Select size="sm" fontSize="0.8rem" value={edit.priority} onChange={(e) => setEdit((x) => ({ ...x, priority: e.target.value }))} aria-label="Priority">
                  {Object.entries(PRIORITY_WORDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              ) : <CustomInput value={PRIORITY_WORDS[wo.priority] || wo.priority} isReadOnly />}
            </FormControl>
            {(otherDate || wo.needByReason) && (
              <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Why this date</CustomFormLabel>
                <CustomInput value={edit.needByReason} isReadOnly={!mayChange} maxLength={500} placeholder={`Not ${formatDate(wo.needByProposed)} as proposed: why?`}
                  onChange={(e) => setEdit((x) => ({ ...x, needByReason: e.target.value }))} data-testid="wo-need-by-reason" aria-label="Why this date" /></FormControl>
            )}
          </SimpleGrid>
        </SectionLayout>

        <JobDetails job={job} />

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Process orders</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="wo-operations" style={{ width: "100%" }}>
            <Thead><Tr><Th {...th}>Step</Th><Th {...th}>Process</Th><Th {...th}>Takes</Th><Th {...th}>Gives</Th><Th {...th}>Machine</Th><Th {...th}>Shift</Th><Th {...th}>Operator</Th>{onFloor && <><Th {...th}>Now</Th><Th {...th}>Material issue</Th></>}</Tr></Thead>
            <Tbody>
              {(wo.operations || []).map((o) => (
                <Tr key={o.seq}>
                  <Td {...td}>{o.seq}</Td><Td {...td}>{o.label}</Td>
                  <Td {...td}>{n(o.inQty)} {o.inUnit}</Td><Td {...td}>{n(o.outQty)} {o.outUnit}</Td>
                  <Td {...td} color={o.run || o.machine ? undefined : "gray.500"}>{o.run ? o.run.machineName || "By hand" : o.machine || "At scheduling"}</Td>
                  <Td {...td} color={o.run?.shiftName || o.shift ? undefined : "gray.500"}>{o.run?.shiftName || o.shift || "At scheduling"}</Td>
                  <Td {...td} color={o.run ? undefined : "gray.500"}>{o.run?.operatorName || "At the start"}</Td>
                  {onFloor && (
                    <>
                      <Td {...td} data-testid={`wo-now-${o.seq}`}>
                        <Link color={o.state === "Ready" ? "green.700" : o.state === "Done" ? "gray.600" : "blue.500"} fontWeight={o.state === "Ready" ? "semibold" : undefined} onClick={() => navigate(`/admin/manufacturing/shop-floor/${id}/${o.seq}`)}>
                          {o.state}{o.run && (o.run.good || o.run.sorting || o.run.scrap || o.run.waste) ? ` (${n(o.run.good)} good${o.run.sorting ? `, ${n(o.run.sorting)} sorting` : ""}${o.run.scrap ? `, ${n(o.run.scrap)} scrap` : ""}, ${n(o.run.waste)} waste)` : ""}
                        </Link>
                      </Td>
                      <Td {...td} data-testid={`wo-issue-${o.seq}`}>
                        <HStack spacing={2} flexWrap="wrap">
                          {(o.issueRequests || []).map((r) => (
                            <Link key={idOf(r)} color="blue.500" onClick={() => navigate(`/admin/manufacturing/material-issue/${idOf(r)}`)}>{r.number} ({r.status.replace(/_/g, " ")})</Link>
                          ))}
                          {/* Asked on its card on the Shop Floor (owner 2026-12-24): here its slips only */}
                          {!(o.issueRequests || []).length && <Tooltip label={o.issueWhy} isDisabled={!o.issueWhy} hasArrow><Text as="span" color="gray.500">-</Text></Tooltip>}
                        </HStack>
                      </Td>
                    </>
                  )}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>

        <HStack mt={4} mb={1} spacing={2}>
          <Text fontSize="sm" fontWeight="bold">Material requisition</Text>
          {wo.mr && <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/inventory/material-requisition/${idOf(wo.mr)}`)} data-testid="wo-mr">{wo.mr.number}</Link>}
          {wo.mr && <Text as="span" fontSize="0.75rem" color="gray.600">{wo.mr.status.replace(/_/g, " ")}</Text>}
        </HStack>
        <Box overflowX="auto">
          <Table size="sm" data-testid="wo-mr-lines" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr><Th {...th}>Item</Th><Th {...th}>Quantity</Th><Th {...th}>For step</Th><Th {...th}>Needed by</Th><Th {...th}>Status</Th><Th {...th}>Issued</Th></Tr></Thead>
            <Tbody>
              {(wo.mr?.lines || []).map((l) => (
                <Tr key={idOf(l)}>
                  <Td {...td}>{l.itemName}{l.specification ? ` (${l.specification})` : ""}</Td>
                  <Td {...td}>{n(l.quantity)} {l.uom}</Td>
                  <Td {...td}>{l.stepSeq ? `${l.stepSeq} ${(wo.operations || []).find((o) => o.seq === l.stepSeq)?.label || ""}` : "-"}</Td>
                  <Td {...td}>{formatDate(wo.mr.requiredBy)}</Td>
                  <Td {...td}><StatusBadge tabs={LINE_TABS} status={l.status} /></Td>
                  <Td {...td} color={l.atFloor ? "gray.500" : undefined}>{l.atFloor ? "Kept on the floor: used at its step" : `${n(l.issuedQty)} ${l.uom}`}</Td>
                </Tr>
              ))}
              {!wo.mr && <Tr><Td {...td} colSpan={6} color="gray.500">No MR: the last one was cancelled</Td></Tr>}
            </Tbody>
          </Table>
        </Box>

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Tools</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="wo-tools" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr><Th {...th}>Tool</Th><Th {...th}>Where it is</Th><Th {...th}>Ready</Th></Tr></Thead>
            <Tbody>
              {(wo.tools || []).map((t, i) => (
                <Tr key={`${t.kind}-${i}`}>
                  <Td {...td}>{t.label}</Td>
                  <Td {...td}><Link color="blue.500" onClick={() => navigate(t.stepId ? `/admin/${STEP_PAGES[t.kind]}/update/${t.stepId}` : "/admin/work-order/tooling-requests")}>{t.says}</Link></Td>
                  <Td {...td}>{t.ready ? "Yes" : "No"}</Td>
                </Tr>
              ))}
              {!(wo.tools || []).length && <Tr><Td {...td} colSpan={3} color="gray.500">The job needs no plate, die or block</Td></Tr>}
            </Tbody>
          </Table>
        </Box>

        {ends && fin && (
          <>
            <HStack mt={4} mb={1} spacing={3} flexWrap="wrap" data-testid="wo-finished">
              <Text fontSize="sm" fontWeight="bold">Finished goods</Text>
              <Text as="span" fontSize="0.75rem" color="gray.600">
                {n(fin.received)} of {n(fin.target)} received; {n(fin.available)} ready to receive{fin.orders ? "" : ` from ${(fin.lastOperations || []).map((o) => o.label).join(", ") || "its last step"}`}
                {fin.finalQc ? `; ${n(fin.accepted)} accepted, ${n(fin.rejected)} rejected, ${n(fin.waitingQc)} waiting for Final QC` : ""}
              </Text>
              {fin.forecast && <Text as="span" fontSize="0.75rem" color={fin.forecast.short > 0 ? "red.600" : "gray.600"} data-testid="wo-expected">{`Will give ${expectedWords(fin.forecast)}${expectedMore(fin.forecast) ? `; ${expectedMore(fin.forecast)}` : ""}`}</Text>}
            </HStack>
            {/* Each sales order by itself after Blanking (owner 2026-12-28) */}
            {fin.orders && (
              <Box overflowX="auto" mb={2}>
                <Table size="sm" data-testid="wo-fg-orders" style={{ width: "100%", minWidth: "max-content" }}>
                  <Thead><Tr><Th {...th}>SOB</Th><Th {...th}>Product</Th><Th {...th}>Customer</Th><Th {...th}>To make</Th><Th {...th}>Made</Th><Th {...th}>Received</Th><Th {...th}>Ready to receive</Th></Tr></Thead>
                  <Tbody>
                    {fin.orders.map((o) => (
                      <Tr key={o.orderId}><Td {...td}>{o.sobNumber || "-"}</Td><Td {...td}>{o.productName || "-"}</Td><Td {...td}>{o.clientName || "-"}</Td><Td {...td}>{n(o.quantity)}</Td><Td {...td}>{n(o.forward)}</Td><Td {...td}>{n(o.received)}</Td><Td {...td}>{n(o.available)}</Td></Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            )}
            <Box overflowX="auto">
              <Table size="sm" data-testid="wo-receipts" style={{ width: "100%", minWidth: "max-content" }}>
                <Thead><Tr><Th {...th}>Receipt</Th><Th {...th}>Date</Th><Th {...th}>Pieces</Th><Th {...th}>Order</Th><Th {...th}>Batch</Th><Th {...th}>Accepted</Th><Th {...th}>Rejected</Th><Th {...th}>Check points</Th><Th {...th}>Status</Th><Th {...th}></Th></Tr></Thead>
                <Tbody>
                  {(fin.receipts || []).flatMap((r) => r.lines.map((l, i) => (
                    <Tr key={`${r.id}-${l.lineNo}`} color={r.status === "cancelled" ? "gray.500" : undefined}>
                      {i === 0 && <><Td {...td} rowSpan={r.lines.length}>{r.number}</Td><Td {...td} rowSpan={r.lines.length}>{formatDate(r.postingDate)}</Td></>}
                      <Td {...td}>{n(l.quantity)}</Td><Td {...td}>{l.orderNumber || "-"}</Td><Td {...td}>{l.batch || "-"}</Td>
                      <Td {...td}>{l.accepted ?? (r.waitsQc ? "-" : n(l.quantity))}</Td>
                      <Td {...td}>{l.rejected ? `${n(l.rejected)}${l.rejectReason ? ` (${l.rejectReason})` : ""}` : "-"}</Td>
                      <Td {...td} title={l.qcTemplate || undefined}><Text as="span" display="inline-block" maxW="260px" whiteSpace="normal">{(l.qcPoints || []).map(markWords).join(", ") || "-"}</Text></Td>
                      {i === 0 && (
                        <>
                          <Td {...td} rowSpan={r.lines.length}>{r.status === "posted" && r.waitsQc ? "Waiting for Final QC" : r.status === "cancelled" ? "Cancelled" : "In finished goods"}</Td>
                          <Td {...td} rowSpan={r.lines.length}>
                            {r.status === "posted" && r.waitsQc && (
                              <HStack spacing={1}>
                                <Tooltip label={may("workOrder_qc")} isDisabled={!may("workOrder_qc")} shouldWrapChildren hasArrow>
                                  <CustomButton style={btn} isDisabled={!!may("workOrder_qc")} data-testid={`wo-final-qc-${r.number}`}
                                    onClick={() => { setQcLines((x) => ({ ...x, [r.id]: Object.fromEntries(r.lines.map((ln) => [ln.lineNo, { accepted: String(ln.quantity), rejected: "0", points: Object.fromEntries((ln.template?.points || []).map((p) => [p.parameter, p.numeric ? "" : "Pass"])) }])) })); setFinAsk({ kind: "qc", r }); }}>Final QC</CustomButton>
                                </Tooltip>
                                {wo.status === "running" && (
                                  <Tooltip label={may("workOrder_complete")} isDisabled={!may("workOrder_complete")} shouldWrapChildren hasArrow>
                                    <CustomButton designType={3} style={btn} isDisabled={!!may("workOrder_complete")} onClick={() => setFinAsk({ kind: "cancel", r })}>Cancel</CustomButton>
                                  </Tooltip>
                                )}
                              </HStack>
                            )}
                          </Td>
                        </>
                      )}
                    </Tr>
                  )))}
                  {!(fin.receipts || []).length && <Tr><Td {...td} colSpan={9} color="gray.500">Nothing received yet</Td></Tr>}
                </Tbody>
              </Table>
            </Box>

            {/* Short by QC's scrap (owner 2026-12-26): what is still to settle and the make-up work orders */}
            {(fin.shortage?.lines?.length > 0 || fin.shortage?.makeUps?.length > 0) && (
              <>
                <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Short by QC scrap</Text>
                <Box overflowX="auto">
                  <Table size="sm" data-testid="wo-shortage" style={{ width: "100%", minWidth: "max-content" }}>
                    <Thead><Tr><Th {...th}>Step</Th><Th {...th}>Scrapped</Th><Th {...th}>Pieces short</Th><Th {...th}>Settled</Th></Tr></Thead>
                    <Tbody>
                      {(fin.shortage.lines || []).map((l) => (
                        <Tr key={idOf(l)}><Td {...td}>{`${l.seq} ${l.label}`}</Td><Td {...td}>{`${n(l.scrap)} ${l.unit}`}</Td><Td {...td}>{`${n(l.pieces)} ${fin.shortage.unit}`}</Td><Td {...td} color="gray.500">Not yet</Td></Tr>
                      ))}
                      {(fin.shortage.makeUps || []).map((m) => (
                        <Tr key={idOf(m)}><Td {...td} colSpan={2}>Make-up work order</Td><Td {...td}>{`${n(m.targetQty)} ${fin.shortage.unit}`}</Td>
                          <Td {...td}><Link color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf(m)}`)}>{`${m.number} (${m.status.replace(/_/g, " ")})`}</Link></Td></Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Box>
              </>
            )}

            {/* Issued against used, per material (PDF page 26 step 04): the difference should be 0 */}
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Material reconciliation</Text>
            <Box overflowX="auto">
              <Table size="sm" data-testid="wo-reconciliation" style={{ width: "100%", minWidth: "max-content" }}>
                <Thead><Tr><Th {...th}>Material</Th><Th {...th}>Planned</Th><Th {...th}>Extra</Th><Th {...th}>Issued</Th><Th {...th}>Used</Th><Th {...th}>Used at job worker</Th><Th {...th}>Lost</Th><Th {...th}>Returned</Th><Th {...th}>In WIP</Th><Th {...th}>At job worker</Th><Th {...th}>Difference</Th></Tr></Thead>
                <Tbody>
                  {(fin.reconciliation || []).map((l) => (
                    <Tr key={idOf(l) || l.mrLineId}>
                      <Td {...td}>{l.itemName}{l.atFloor ? " (floor)" : ""}</Td>
                      <Td {...td}>{n(l.planned)} {l.uom}</Td><Td {...td}>{l.extra ? n(l.extra) : "-"}</Td><Td {...td}>{n(l.issued)}</Td><Td {...td}>{n(l.used)}</Td>
                      <Td {...td}>{l.usedAtJobWorker ? n(l.usedAtJobWorker) : "-"}</Td><Td {...td}>{l.lost ? n(l.lost) : "-"}</Td><Td {...td}>{l.returned ? n(l.returned) : "-"}</Td>
                      <Td {...td}>{l.inWip ? n(l.inWip) : "-"}</Td><Td {...td}>{l.atJobWorker ? n(l.atJobWorker) : "-"}</Td>
                      <Td {...td} color={l.difference ? "red.600" : undefined} fontWeight={l.difference ? "semibold" : undefined}>{n(l.difference)}</Td>
                    </Tr>
                  ))}
                  {!(fin.reconciliation || []).length && <Tr><Td {...td} colSpan={11} color="gray.500">No MR</Td></Tr>}
                </Tbody>
              </Table>
            </Box>
          </>
        )}

        {ends && <JobTimes woId={id} at={wo} />}

        <FormControl mt={4}><CustomFormLabel>Notes</CustomFormLabel>
          <CustomInput value={edit.notes} onChange={(e) => setEdit((x) => ({ ...x, notes: e.target.value }))} isReadOnly={!mayChange} maxLength={2000} aria-label="Notes" /></FormControl>
      </FormLayout>

      <ButtonsLayout>
        <PrintJob endpoint={`/work-order/${id}/pdf`} fileName={`${wo.number}.pdf`} />
        <JobWholeButton path={`/work-order/${id}`} />
        {mayPriority && <CustomButton onClick={save} isLoading={busy} isDisabled={!dirty} style={btn} data-testid="wo-save">Save</CustomButton>}
        {created && mrDraft && (
          <Tooltip label={sendWhy} isDisabled={!sendWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={sendMr} isLoading={busy} isDisabled={!!sendWhy} style={btn} data-testid="wo-send-mr">Send MR to procurement</CustomButton>
          </Tooltip>
        )}
        {wo.status === "material_pending" && (() => {
          const why = !hasPermission("jobcardgenerate_update") ? "You do not have the right to change a Work Order" : (wo.readyWhy || []).length ? `Not yet: ${wo.readyWhy.join("; ")}` : "";
          return (
            <Tooltip label={<Box whiteSpace="pre-line">{why}</Box>} isDisabled={!why} shouldWrapChildren hasArrow>
              <CustomButton onClick={markReady} isLoading={busy} isDisabled={!!why} style={btn} data-testid="wo-ready">Ready to schedule</CustomButton>
            </Tooltip>
          );
        })()}
        {/* A few pieces first for the customer (owner 2027-01-01), before the job is released */}
        {["created", "material_pending", "ready_to_schedule"].includes(wo.status) && !wo.makeUpOf && (() => {
          const why = may("jobcardgenerate_create") || wo.sampleWhy || "";
          return (
            <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
              <CustomButton designType={3} onClick={() => { setMu({ pieces: "", reason: "" }); setFinAsk({ kind: "sample" }); }} isDisabled={!!why} style={btn} data-testid="wo-make-sample">Make a sample first</CustomButton>
            </Tooltip>
          );
        })()}
        {wo.sample && !wo.sample.result && wo.status !== "cancelled" && (() => {
          const why = may("jobcardgenerate_update") || wo.sample.answerWhy || "";
          return (
            <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
              <CustomButton onClick={() => { setAns({ result: "", by: "", on: dayIn() }); setFinAsk({ kind: "answer" }); }} isDisabled={!!why} style={btn} data-testid="wo-sample-answer">Customer&apos;s answer</CustomButton>
            </Tooltip>
          );
        })()}
        {/* Placed and released step by step on its Shop Floor card (owner 2026-12-24) */}
        {(wo.status === "ready_to_schedule" || onFloor) && <CustomButton onClick={() => navigate(`/admin/manufacturing/shop-floor/${id}`)} style={btn} data-testid="wo-open-board">Open Shop Floor</CustomButton>}
        {/* The job ticket that goes with the job on the floor: a QR for the work order and one for each operation (scanned at the machine) */}
        <CustomButton designType={3} isLoading={busy} style={btn} data-testid="wo-ticket" onClick={() => act(() => printLabels({
          title: `${wo.number} job ticket`, heading: `Job ticket ${wo.number}`, big: true,
          facts: [["Product", wo.productName], ["Customer", wo.clientName], ["To make", `${n(wo.targetQty)} pcs`], ["Due", formatDate(wo.dueDate)]],
          labels: [{ code: wo.number, title: `Work Order ${wo.number}`, lines: [wo.productName] },
            ...(wo.operations || []).map((o) => ({ code: `${wo.number}/${o.seq}`, title: `${o.seq} ${o.label}`, lines: [`In ${n(o.inQty)} ${o.inUnit} · Out ${n(o.outQty)} ${o.outUnit}`, o.machine ? `Machine: ${o.machine}` : null] }))],
        }), null, "Not printed")}>Print job ticket</CustomButton>
        {["running", "completed", "closed"].includes(wo.status) && hasPermission("scrap_declare") && <CustomButton designType={3} onClick={() => navigate(`/admin/manufacturing/scrap?wo=${id}`)} style={btn} data-testid="wo-declare-scrap">Declare scrap</CustomButton>}
        {/* Its end, one button at a time: receive what its last step gave, then Complete, then Close after Final QC */}
        {fin && wo.status === "running" && fin.available > 0 && (
          <Tooltip label={receiveWhy} isDisabled={!receiveWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => { setRecv({ quantity: String(fin.available || ""), postingDate: dayIn(), orders: Object.fromEntries((fin.orders || []).map((o) => [o.orderId, String(o.available)])) }); setFinAsk({ kind: "receive" }); }} isDisabled={!!receiveWhy} style={btn} data-testid="wo-receive">Receive finished goods</CustomButton>
          </Tooltip>
        )}
        {/* Short by QC's scrap: made up or closed short before it completes (owner 2026-12-26) */}
        {fin && fin.shortage?.lines?.length > 0 && onFloor && (() => {
          const why = fin.shortage.makeUpWhy || may("workOrder_complete");
          return (
            <>
              <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
                <CustomButton onClick={() => { setMu({ pieces: String(fin.shortage.toMake ?? fin.shortage.pieces), reason: "" }); setFinAsk({ kind: "makeUp" }); }} isDisabled={!!why} style={btn} data-testid="wo-make-up">Make up</CustomButton>
              </Tooltip>
              <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
                <CustomButton designType={3} onClick={() => { setMu({ pieces: "", reason: "" }); setFinAsk({ kind: "closeShort" }); }} isDisabled={!!why} style={btn} data-testid="wo-close-short">Close short</CustomButton>
              </Tooltip>
            </>
          );
        })()}
        {fin && wo.status === "running" && !(fin.available > 0) && (
          <Tooltip label={<Box whiteSpace="pre-line">{completeWhy}</Box>} isDisabled={!completeWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => setFinAsk({ kind: "complete" })} isDisabled={!!completeWhy} style={btn} data-testid="wo-complete">Complete</CustomButton>
          </Tooltip>
        )}
        {fin && wo.status === "completed" && (
          <Tooltip label={closeWhy} isDisabled={!closeWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => act(() => apiClient.post(`/work-order/${id}/close`, {}), `${wo.number} closed`, "Not closed").then((ok) => ok && Promise.all([load(), loadFin()]))} isLoading={busy} isDisabled={!!closeWhy} style={btn} data-testid="wo-close">Close work order</CustomButton>
          </Tooltip>
        )}
        {created && !wo.mr && (
          <Tooltip label={sendWhy} isDisabled={!sendWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={makeMr} isLoading={busy} isDisabled={!!sendWhy} style={btn} data-testid="wo-make-mr">Make MR</CustomButton>
          </Tooltip>
        )}
        {/* Stopped for good while it is made (owner 2026-12-26: the customer cancels); one with nothing issued yet is cancelled */}
        {onFloor && fin?.stop && (() => {
          const why = fin.stop.why || may("workOrder_complete");
          return (
            <Tooltip label={<Box whiteSpace="pre-line">{why}</Box>} isDisabled={!why} shouldWrapChildren hasArrow>
              <CustomButton designType={3} onClick={() => { setMu({ pieces: "", reason: "" }); setFinAsk({ kind: "stop" }); }} isDisabled={!!why} style={btn} data-testid="wo-stop">Stop job</CustomButton>
            </Tooltip>
          );
        })()}
        {!["running", "cancelled", "completed", "closed"].includes(wo.status) && !fin?.stop && hasPermission("jobcardgenerate_delete") && <CustomButton designType={3} onClick={() => setCancelAsk(true)} style={btn}>Cancel work order</CustomButton>}
        <CustomButton designType={3} onClick={() => navigate(-1)} style={btn}>Close</CustomButton>
      </ButtonsLayout>

      <ReasonDialog
        isOpen={finAsk?.kind === "sample"}
        title={`Make a sample first: ${wo.number}`}
        prompt="A small work order of the same plan. This job is released once the customer approves the sample."
        hideReason
        minLength={0}
        confirmLabel="Make the sample job"
        colorScheme="blue"
        validate={() => (Number.isInteger(Number(mu.pieces)) && Number(mu.pieces) > 0 && Number(mu.pieces) < wo.targetQty ? "" : `1 to ${n(wo.targetQty - 1)} pieces`)}
        onClose={() => setFinAsk(null)}
        onConfirm={async () => { const res = await apiClient.post(`/work-order/${id}/sample`, { pieces: Number(mu.pieces) }); setFinAsk(null); navigate(`/admin/work-order/view/${idOf(res.data.made)}`); }}
      >
        <FormControl mb={2}><CustomFormLabel>Sample pieces</CustomFormLabel><CustomInput type="number" min={1} value={mu.pieces} onChange={(e) => setMu((x) => ({ ...x, pieces: e.target.value }))} aria-label="Sample pieces" data-testid="wo-sample-pieces" /></FormControl>
      </ReasonDialog>
      <ReasonDialog
        isOpen={finAsk?.kind === "answer"}
        title={`Customer's answer: ${wo.number}`}
        placeholder={ans.result === "changes" ? "What the customer wants changed" : "Note (optional)"}
        minLength={ans.result === "changes" ? 5 : 0}
        confirmLabel="Save"
        colorScheme="blue"
        validate={() => (!ans.result ? "Approved, or changes asked?" : ans.by.trim().length < 2 ? "Who at the customer said so?" : "")}
        onClose={() => setFinAsk(null)}
        onConfirm={async (note) => { const res = await apiClient.post(`/work-order/${id}/sample-answer`, { ...ans, note: note || null }); setFinAsk(null); take(res.data); }}
      >
        <SimpleGrid columns={3} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Answer</CustomFormLabel>
            <Select size="sm" fontSize="0.8rem" value={ans.result} onChange={(e) => setAns((x) => ({ ...x, result: e.target.value }))} aria-label="Answer" data-testid="wo-answer-result"><option value="">Choose</option><option value="approved">Approved</option><option value="changes">Changes asked</option></Select></FormControl>
          <FormControl><CustomFormLabel>Who said so</CustomFormLabel><CustomInput value={ans.by} maxLength={120} onChange={(e) => setAns((x) => ({ ...x, by: e.target.value }))} aria-label="Who said so" data-testid="wo-answer-by" /></FormControl>
          <FormControl><CustomFormLabel>When</CustomFormLabel><CustomInput type="date" value={ans.on} max={dayIn()} onChange={(e) => setAns((x) => ({ ...x, on: e.target.value }))} aria-label="When" /></FormControl>
        </SimpleGrid>
      </ReasonDialog>

      {/* Finished goods received from its last step: into finished goods for its orders, split by the sheet's UPS */}
      <ReasonDialog
        isOpen={finAsk?.kind === "receive"}
        title={`Receive finished goods: ${wo.number}`}
        prompt={`${n(fin?.available)} pieces are ready and not received. They go into finished goods for the job's orders${fin?.finalQc ? ", waiting for Final QC" : ""}.`}
        placeholder="Note (optional)"
        confirmLabel="Receive"
        colorScheme="blue"
        minLength={0}
        validate={() => (fin?.orders ? recvWhy : !(Number(recv.quantity) > 0) ? "Give the pieces received" : Number(recv.quantity) > Number(fin?.available) ? `At most ${fin?.available}` : "")}
        onClose={() => setFinAsk(null)}
        onConfirm={() => finish("receive", { ...(fin?.orders ? { orders: fin.orders.map((o) => ({ orderId: o.orderId, quantity: Number(recv.orders[o.orderId]) || 0 })) } : { quantity: Number(recv.quantity) }), postingDate: recv.postingDate || undefined }, `${n(fin?.orders ? recvTotal : recv.quantity)} pieces received`)}
      >
        <SimpleGrid columns={2} spacing={3} mb={2}>
          <FormControl><CustomFormLabel>Pieces</CustomFormLabel><CustomInput type="number" min={1} step={1} isReadOnly={!!fin?.orders} value={fin?.orders ? recvTotal : recv.quantity} onChange={(e) => setRecv((x) => ({ ...x, quantity: e.target.value }))} aria-label="Pieces received" data-testid="wo-receive-qty" /></FormControl>
          <FormControl><CustomFormLabel>Posting date</CustomFormLabel><CustomInput type="date" value={recv.postingDate} onChange={(e) => setRecv((x) => ({ ...x, postingDate: e.target.value }))} aria-label="Posting date" /></FormControl>
        </SimpleGrid>
        {fin?.orders && (
          <Box maxH="45vh" overflowY="auto" mb={2}>
            <Table size="sm" data-testid="wo-receive-orders">
              <Thead><Tr><Th {...th}>Sales order</Th><Th {...th}>Ready</Th><Th {...th}>Received now</Th></Tr></Thead>
              <Tbody>
                {fin.orders.map((o) => (
                  <Tr key={o.orderId}><Td {...td}>{[o.sobNumber, o.productName].filter(Boolean).join(" ")}</Td><Td {...td}>{n(o.available)}</Td>
                    <Td {...td}><CustomInput type="number" min={0} step={1} value={recv.orders[o.orderId] ?? ""} isReadOnly={!o.available} onChange={(e) => setRecv((x) => ({ ...x, orders: { ...x.orders, [o.orderId]: e.target.value } }))} aria-label={`${o.sobNumber} received`} /></Td></Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        )}
      </ReasonDialog>

      {/* Final QC of one receipt: each order's pieces accepted or rejected (rejected to quarantine, with why) */}
      <ReasonDialog
        isOpen={finAsk?.kind === "qc"}
        title={`Final QC: ${finAsk?.r?.number || ""}`}
        prompt="Accepted pieces become free for dispatch; rejected ones go to quarantine. Give why in each line that rejects."
        placeholder="Note (optional)"
        confirmLabel="Record Final QC"
        colorScheme="blue"
        minLength={0}
        validate={() => {
          const r = finAsk?.r;
          for (const l of r?.lines || []) {
            const g = qcOf(r)[l.lineNo] || {};
            if (Number(g.accepted || 0) + Number(g.rejected || 0) !== l.quantity) return `Line ${l.lineNo}: accepted and rejected add up to ${l.quantity}`;
            if (Number(g.rejected) > 0 && (g.reason || "").trim().length < 5) return `Line ${l.lineNo}: why are they rejected?`;
            const points = l.template?.points || [];
            const empty = points.filter((p) => pointEmpty(p, g.points?.[p.parameter]));
            if (empty.length) return `Line ${l.lineNo}: mark ${empty.map((p) => p.parameter).join(", ")}`;
            if (Number(g.accepted) > 0 && points.some((p) => pointFails(p, g.points?.[p.parameter]))) return `Line ${l.lineNo}: a check point failed, nothing can be accepted`;
          }
          return "";
        }}
        onClose={() => setFinAsk(null)}
        onConfirm={(note) => finish(`receipts/${finAsk.r.id}/final-qc`, { note: note || undefined, lines: finAsk.r.lines.map((l) => ({ lineNo: l.lineNo, accepted: Number(qcOf(finAsk.r)[l.lineNo]?.accepted || 0), rejected: Number(qcOf(finAsk.r)[l.lineNo]?.rejected || 0), reason: qcOf(finAsk.r)[l.lineNo]?.reason || undefined, points: Object.entries(qcOf(finAsk.r)[l.lineNo]?.points || {}).map(([parameter, value]) => ({ parameter, value })) })) }, "Final QC recorded")}
      >
        <Table size="sm" mb={2}>
          <Thead><Tr><Th {...th}>Order</Th><Th {...th}>Pieces</Th><Th {...th}>Accepted</Th><Th {...th}>Rejected</Th><Th {...th}>Why rejected</Th></Tr></Thead>
          <Tbody>
            {(finAsk?.r?.lines || []).map((l) => {
              const g = qcOf(finAsk.r)[l.lineNo] || {};
              const set = (k, v) => setQcLines((x) => ({ ...x, [finAsk.r.id]: { ...x[finAsk.r.id], [l.lineNo]: { ...g, [k]: v, ...(k === "rejected" ? { accepted: String(Math.max(0, l.quantity - Number(v || 0))) } : {}) } } }));
              return (
                <Tr key={l.lineNo}>
                  <Td {...td}>{l.orderNumber || "-"}</Td><Td {...td}>{n(l.quantity)}</Td>
                  <Td {...td}><CustomInput type="number" min={0} step={1} value={g.accepted ?? ""} onChange={(e) => set("accepted", e.target.value)} aria-label={`Line ${l.lineNo} accepted`} /></Td>
                  <Td {...td}><CustomInput type="number" min={0} step={1} value={g.rejected ?? ""} onChange={(e) => set("rejected", e.target.value)} aria-label={`Line ${l.lineNo} rejected`} /></Td>
                  <Td {...td}><CustomInput value={g.reason ?? ""} maxLength={500} isReadOnly={!(Number(g.rejected) > 0)} onChange={(e) => set("reason", e.target.value)} aria-label={`Line ${l.lineNo} why rejected`} /></Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
        {(finAsk?.kind === "qc" ? finAsk.r.lines : []).filter((l) => l.template).map((l) => {
          const g = qcOf(finAsk.r)[l.lineNo] || {};
          const mark = (p, v) => setQcLines((x) => ({ ...x, [finAsk.r.id]: { ...x[finAsk.r.id], [l.lineNo]: { ...g, points: { ...g.points, [p.parameter]: v } } } }));
          return (
            <Table size="sm" mb={2} key={l.lineNo} data-testid={`final-points-${l.lineNo}`}>
              <Thead><Tr><Th {...th}>{`${l.orderNumber || ""} ${l.template.name}`}</Th><Th {...th}>Asks</Th><Th {...th}>Found</Th></Tr></Thead>
              <Tbody>
                {l.template.points.map((p) => (
                  <Tr key={p.parameter}>
                    <Td {...td}>{p.parameter}</Td><Td {...td}>{asksOf(p)}</Td>
                    <Td {...td}>{p.numeric
                      ? <CustomInput type={manySamples(p) ? "text" : "number"} step="any" placeholder={manySamples(p) ? `${p.samples} readings, commas between` : undefined} color={pointFails(p, g.points?.[p.parameter]) ? "red.600" : undefined} value={g.points?.[p.parameter] ?? ""} onChange={(e) => mark(p, e.target.value)} aria-label={`Line ${l.lineNo} ${p.parameter}`} />
                      : <Select size="sm" fontSize="0.8rem" value={g.points?.[p.parameter] ?? "Pass"} onChange={(e) => mark(p, e.target.value)} aria-label={`Line ${l.lineNo} ${p.parameter}`}><option value="Pass">Pass</option><option value="Fail">Fail</option></Select>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          );
        })}
      </ReasonDialog>

      <ReasonDialog
        isOpen={finAsk?.kind === "cancel"}
        title={`Cancel ${finAsk?.r?.number || ""}?`}
        prompt="Its pieces come out of finished goods and can be received again."
        placeholder="Why it is cancelled (e.g. wrong count)"
        confirmLabel="Cancel the receipt"
        closeLabel="Back"
        onClose={() => setFinAsk(null)}
        onConfirm={(reason) => finish(`receipts/${finAsk.r.id}/cancel`, { reason }, `${finAsk.r.number} cancelled`)}
      />

      <ReasonDialog
        isOpen={finAsk?.kind === "complete"}
        title={`Complete ${wo.number}?`}
        prompt={finShort ? `${fin.orders ? fin.orders.filter((o) => o.short > 0).map((o) => `${o.sobNumber}: ${n(o.received)} of ${n(o.quantity)}`).join("; ") : `${n(fin.received)} of ${n(fin.target)}`} pieces were made: say why it is completed short. Its MR is closed: what was not issued is not needed.` : "Its MR is closed: what was not issued is not needed."}
        placeholder={finShort ? "Why fewer pieces (e.g. the sheets ran out)" : "Note (optional)"}
        confirmLabel="Complete"
        colorScheme="blue"
        minLength={finShort ? 5 : 0}
        onClose={() => setFinAsk(null)}
        onConfirm={(note) => finish("complete", { note: note || undefined }, `${wo.number} completed`)}
      />

      <ReasonDialog
        isOpen={finAsk?.kind === "makeUp"}
        title={`Make up the scrap: ${wo.number}`}
        prompt={`${n(fin?.shortage?.pieces)} ${fin?.shortage?.unit || "pcs"} short by QC scrap. A make-up work order is made for the same job (its route, tools and the plan's share of the material), Created: send its MR to procurement.`}
        placeholder="Note (optional)"
        confirmLabel="Make the make-up work order"
        colorScheme="blue"
        minLength={0}
        validate={() => (!(Number(mu.pieces) > 0) || !Number.isInteger(Number(mu.pieces)) ? "Give the pieces to make up (a whole number)" : "")}
        onClose={() => setFinAsk(null)}
        onConfirm={() => finish("make-up", { pieces: Number(mu.pieces) }, "Make-up work order made")}
      >
        <FormControl mb={2}><CustomFormLabel>{`Pieces to make up (${fin?.shortage?.unit || "pcs"})`}</CustomFormLabel>
          <CustomInput type="number" min={1} step={1} value={mu.pieces} onChange={(e) => setMu((x) => ({ ...x, pieces: e.target.value }))} aria-label="Pieces to make up" data-testid="wo-make-up-pieces" /></FormControl>
      </ReasonDialog>

      <ReasonDialog
        isOpen={finAsk?.kind === "closeShort"}
        title={`Close short: ${wo.number}`}
        prompt={`${n(fin?.shortage?.pieces)} ${fin?.shortage?.unit || "pcs"} short by QC scrap are not made up. Say why.`}
        placeholder="Note"
        confirmLabel="Close short"
        colorScheme="blue"
        minLength={0}
        validate={() => (!mu.reason ? "Why is it not made up? Choose a reason" : "")}
        onClose={() => setFinAsk(null)}
        onConfirm={(note) => {
          const r = (fin?.shortage?.closeShortReasons || []).find((x) => x.code === mu.reason);
          if (r?.needsNote && !note) throw new Error(`"${r.label}" needs a note: say why`);
          return finish("close-short", { reason: mu.reason, note: note || undefined }, "Closed short");
        }}
      >
        <FormControl mb={2}><CustomFormLabel>Why</CustomFormLabel>
          <Select size="sm" fontSize="0.8rem" value={mu.reason} onChange={(e) => setMu((x) => ({ ...x, reason: e.target.value }))} aria-label="Why not made up" data-testid="wo-close-short-reason">
            <option value="">Choose</option>
            {(fin?.shortage?.closeShortReasons || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </Select></FormControl>
      </ReasonDialog>

      <ReasonDialog
        isOpen={finAsk?.kind === "stop"}
        title={`Stop ${wo.number}?`}
        prompt={null}
        placeholder="Note"
        confirmLabel="Stop job"
        minLength={0}
        validate={() => (!mu.reason ? "Why is the job stopped? Choose a reason" : "")}
        onClose={() => setFinAsk(null)}
        onConfirm={(note) => finish("stop", { reason: mu.reason, note: note || undefined }, `${wo.number} stopped`)}
      >
        <Table size="sm" mb={2} data-testid="wo-stop-what">
          <Tbody>
            {(fin?.stop?.material || []).map((m) => <Tr key={m.mrLineId}><Td {...td}>Back to the store</Td><Td {...td}>{`${m.itemName}: ${n(m.quantity)} ${m.uom}`}</Td></Tr>)}
            {(fin?.stop?.scrap || []).map((s) => <Tr key={s.seq}><Td {...td}>Scrapped</Td><Td {...td}>{`${n(s.quantity)} ${s.unit} after ${s.label}`}</Td></Tr>)}
          </Tbody>
        </Table>
        <FormControl mb={2}><CustomFormLabel>Why</CustomFormLabel>
          <Select size="sm" fontSize="0.8rem" value={mu.reason} onChange={(e) => setMu((x) => ({ ...x, reason: e.target.value }))} aria-label="Why the job is stopped" data-testid="wo-stop-reason">
            <option value="">Choose</option>
            {(fin?.stop?.reasons || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </Select></FormControl>
      </ReasonDialog>

      <ReasonDialog
        isOpen={cancelAsk}
        title={`Cancel ${wo.number}?`}
        prompt="It stays readable; a draft MR is cancelled with it (an MR sent to procurement is cancelled there first). Say why it is cancelled."
        placeholder="e.g. The customer moved the order"
        confirmLabel="Cancel with the reason"
        closeLabel="Back"
        colorScheme="red"
        onClose={() => setCancelAsk(false)}
        onConfirm={async (reason) => {
          const res = await act(() => apiClient.post(`/work-order/${id}/cancel`, { reason }), `${wo.number} cancelled`, "Not cancelled");
          setCancelAsk(false);
          if (res?.data) take(res.data);
        }}
      />
    </Box>
  );
}
