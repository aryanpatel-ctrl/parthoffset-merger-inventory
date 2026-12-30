import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, FormControl, HStack, Link, SimpleGrid, Skeleton, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { usePermission } from "../../../hooks/usePermission";
import { JWO_TABS, jwoColour } from "../woWords";
import JobWorkGoesWith from "../components/JobWorkGoesWith";
import { OperationDetails } from "../components/JobDetails";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";

/** Owner 2026-12-25: Draft (Send for challan) → Challan (at the job worker) → Inward Receipt (good back, waste worked out, QC) → Closed */
const JWO_STEPS = [
  { key: "draft", label: "Draft", step: 1 },
  { key: "challan", label: "Challan", step: 2 },
  { key: "inward", label: "Inward Receipt", step: 3 },
  { key: "closed", label: "Closed", step: 4, isSuccess: true },
];
const stepOfTab = (tab) => ({ draft: 1, challan: 2, inward: 3, closed: 5 })[tab] || 1;

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");

/**
 * One job work order (manufacturing step 10; the 40-page PDF page 13): the challan (job worker, quantity of the
 * operation's input, expected return, vehicle, transporter, e-way bill), what goes with it (its material, tools and other
 * things, chosen on the draft: JobWorkGoesWith), and what came back. Draft: changed and Sent (greyed with what is missing on hover) or cancelled with why.
 * At the job worker: Receive (only the good is typed, the waste worked out from what is outside); each
 * receipt is checked by QC on its operation's page before it goes on. Close once nothing is outside and QC has taken
 * every receipt, its tools are back and the things that must come back are back or kept with why (its unused material
 * comes back where it went from: the store, the floor, or work in process). No rate: the bill is the accounts software's
 */
export default function JobWorkDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [j, setJ] = useState(null);
  const [ask, setAsk] = useState(null);
  const [edit, setEdit] = useState(null);
  const [rcv, setRcv] = useState({ good: "", more: false });
  const [goesDirty, setGoesDirty] = useState(false);

  const load = useCallback(() => apiClient.get(`/job-work/${id}`).then((res) => { setJ(res.data); setEdit(null); }).catch(() => setJ(false)), [id]);
  useEffect(() => { load(); }, [load]);
  if (j === false) return <Text p={4} fontSize="sm">This job work order could not be read.</Text>;
  if (!j) return <Skeleton h="200px" m={4} />;

  const may = hasPermission("workOrder_jobwork");
  const noRight = may ? "" : "You do not have the right to work on job work orders (workOrder_jobwork)";
  const op = j.op;
  const draft = j.status === "draft";
  const v = edit || { quantity: String(j.quantity), expectedReturn: j.expectedReturn || "", vehicle: j.vehicle || "", transporter: j.transporter || "", ewayBill: j.ewayBill || "" };
  const set = (k) => (e) => setEdit({ ...v, [k]: e.target.value });
  const doPost = async (path, body, ok, fail) => {
    const res = await act(() => apiClient.post(`/job-work/${id}/${path}`, body || {}), ok, fail);
    if (res?.data) setJ(res.data);
    return res;
  };
  const save = async () => {
    const res = await act(() => apiClient.put(`/job-work/${id}`, { quantity: Number(v.quantity), expectedReturn: v.expectedReturn, vehicle: v.vehicle || null, transporter: v.transporter || null, ewayBill: v.ewayBill || null }), "Saved", "Not saved");
    if (res?.data) { setJ(res.data); setEdit(null); }
  };
  const sendWhy = noRight || (edit ? "Save the changes first" : goesDirty ? "Save what goes with it first" : j.sendWhy || "");
  const receiveWhy = noRight || j.receiveWhy || "";
  const closeWhy = noRight || j.closeWhy || "";
  // Owner 2026-12-27, 2026-12-30: the good and the sorting are typed; the rest of what is at the job worker is the waste,
  // and only the good goes to QC (the sorting goes on beside it). More still to come (ticked): no waste yet, the rest stays at the job worker
  const outMakes = op.outQty > 0 && op.inQty > 0 ? Math.floor(Math.round(((j.outside * op.outQty) / op.inQty) * 1000) / 1000) : Math.floor(j.outside || 0);
  const rcvGood = Number(rcv.good) || 0;
  const rcvSorting = j.takesSorting ? Number(rcv.sorting) || 0 : 0;
  const rcvKept = rcvGood + rcvSorting;
  const rcvWaste = rcv.more ? 0 : outMakes - rcvKept;
  const cancelled = j.status === "cancelled";

  return (
    <Box data-testid="job-work-doc">
      <Helmet><title>{`${j.number || "Job work order"} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <Box mb={2} data-testid="jwo-steps">
          <StatusFlowStepper docType="jobWork" steps={JWO_STEPS} currentStatus={cancelled ? "cancelled" : j.tab || j.status} currentStep={stepOfTab(j.tab)} reachedStep={cancelled ? (j.number ? 2 : 1) : 0} />
        </Box>
        {(j.before || []).length > 0 && (
          <Box mb={2} fontSize="0.8rem" data-testid="jwo-before">
            {j.before.map((b) => (
              <Text key={b.seq}>{`From ${b.seq} ${b.label}: ${n(b.input)} ${b.inUnit || ""} in, ${n(b.good)} good, ${b.sorting ? `${n(b.sorting)} sorting, ` : ""}${b.scrap ? `${n(b.scrap)} scrap, ` : ""}${n(b.waste)} waste${b.done ? "" : " (still running)"}. `}<b>{`${n(b.forward)} ${b.outUnit || op.inUnit} go on to ${op.label}`}</b></Text>
            ))}
          </Box>
        )}
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Job Work Order</CustomFormLabel>
              <HStack><CustomInput value={j.number || "Draft"} isReadOnly /><Box flexShrink={0}><Tag size="sm" variant="solid" bg={jwoColour(j.tab || j.status)} color="white" whiteSpace="nowrap" data-testid="jwo-status">{JWO_TABS[j.tab]?.label || j.statusWord}</Tag></Box></HStack></FormControl>
            <FormControl><CustomFormLabel>Work Order</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf(j.wo)}`)}>{j.wo.number}</Link></FormControl>
            <FormControl><CustomFormLabel>Operation</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/shop-floor/${idOf(j.wo)}/${op.seq}`)}>{`${op.seq} ${op.label}: ${op.state || "-"}`}</Link></FormControl>
            <FormControl><CustomFormLabel>Product</CustomFormLabel><CustomInput value={j.wo.productName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>From</CustomFormLabel>
              {j.downtime ? <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/downtime/view/${idOf(j.downtime)}`)}>{`Machine down: ${j.downtime.number}`}</Link> : <CustomInput value="The plan (placed at the job worker)" isReadOnly />}</FormControl>
            <FormControl><CustomFormLabel>Job worker</CustomFormLabel><CustomInput value={`${j.supplierName || "-"}${j.supplierCode ? ` (${j.supplierCode})` : ""}`} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>{`Quantity (${op.inUnit})`}</CustomFormLabel><CustomInput type="number" value={v.quantity} onChange={set("quantity")} isReadOnly={!draft || !may} data-testid="jwo-quantity" /></FormControl>
            <FormControl><CustomFormLabel>Expected back</CustomFormLabel>
              {draft && may ? <CustomInput type="date" value={v.expectedReturn} onChange={set("expectedReturn")} /> : <CustomInput value={`${formatDate(j.expectedReturn)}${j.overdue ? " (late)" : ""}`} isReadOnly color={j.overdue ? "red.600" : undefined} />}</FormControl>
            <FormControl><CustomFormLabel>Vehicle</CustomFormLabel><CustomInput value={v.vehicle} onChange={set("vehicle")} isReadOnly={!draft || !may} /></FormControl>
            <FormControl><CustomFormLabel>Transporter</CustomFormLabel><CustomInput value={v.transporter} onChange={set("transporter")} isReadOnly={!draft || !may} /></FormControl>
            <FormControl><CustomFormLabel>E-way bill</CustomFormLabel><CustomInput value={v.ewayBill} onChange={set("ewayBill")} isReadOnly={!draft || !may} /></FormControl>
            <FormControl><CustomFormLabel>{`Back good / ${j.takesSorting ? "sorting / " : ""}waste (${op.outUnit})`}</CustomFormLabel><CustomInput value={`${n(j.received.good)} / ${j.takesSorting ? `${n(j.received.sorting)} / ` : ""}${n(j.received.waste)}`} isReadOnly data-testid="jwo-received" /></FormControl>
            <FormControl><CustomFormLabel>{`Still outside (${op.inUnit})`}</CustomFormLabel><CustomInput value={j.status === "sent" ? n(j.outside) : "-"} isReadOnly data-testid="jwo-outside" /></FormControl>
            <FormControl><CustomFormLabel>Sent</CustomFormLabel><CustomInput value={j.sentAt ? when(j.sentAt) : "-"} isReadOnly /></FormControl>
            {j.changeReason && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Why this job worker</CustomFormLabel><CustomInput value={j.changeReason} isReadOnly /></FormControl>}
            {j.note && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Note</CustomFormLabel><CustomInput value={j.note} isReadOnly /></FormControl>}
            {j.closeNote && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Closed</CustomFormLabel><CustomInput value={j.closeNote} isReadOnly /></FormControl>}
          </SimpleGrid>
        </SectionLayout>
        <OperationDetails job={j.job} />

        <JobWorkGoesWith j={j} id={id} may={may} onChange={setJ} onDirty={setGoesDirty} />

        {j.receipts.length > 0 && (<>
        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Received</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="jwo-receipts" style={{ width: "100%", minWidth: "max-content" }}>
            <Thead><Tr><Th {...th}>Entry</Th><Th {...th}>When</Th><Th {...th}>Good</Th>{j.takesSorting && <Th {...th}>Sorting</Th>}<Th {...th}>Waste</Th><Th {...th}>Why waste</Th><Th {...th}>{`Input (${op.inUnit})`}</Th><Th {...th}>QC</Th><Th {...th}>Note</Th></Tr></Thead>
            <Tbody>
              {j.receipts.map((r) => (
                <Tr key={r.entryNo} color={r.cancelledAt ? "gray.400" : undefined}>
                  <Td {...td}>{r.entryNo}</Td><Td {...td}>{when(r.createdAt)}</Td><Td {...td}>{n(r.good)}</Td>{j.takesSorting && <Td {...td}>{n(r.sorting)}</Td>}<Td {...td}>{n(r.waste)}</Td><Td {...td}>{r.wasteReason || "-"}</Td>
                  <Td {...td}>{n(r.input)}</Td>
                  <Td {...td}>{r.cancelledAt ? "-" : r.qc ? <Link color="blue.500" onClick={() => navigate(`/admin/manufacturing/shop-floor/${idOf(j.wo)}/${op.seq}`)}>{r.qc.word}</Link> : "-"}</Td>
                  <Td {...td}>{r.cancelledAt ? `Cancelled: ${r.cancelReason}` : r.note || "-"}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
        </>)}
      </FormLayout>

      <ButtonsLayout>
        {draft && edit && <CustomButton onClick={save} isLoading={busy} style={btn} data-testid="jwo-save">Save</CustomButton>}
        {draft && (
          <Tooltip label={<Box whiteSpace="pre-line">{sendWhy.split("; ").join("\n")}</Box>} isDisabled={!sendWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => doPost("send", {}, "Sent to the job worker on its challan", "Not sent")} isLoading={busy} isDisabled={!!sendWhy} style={btn} data-testid="jwo-send">Send for challan</CustomButton>
          </Tooltip>
        )}
        {j.status === "sent" && (
          <Tooltip label={receiveWhy} isDisabled={!receiveWhy} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => { setRcv({ good: "", more: false }); setAsk("receive"); }} isDisabled={!!receiveWhy} style={btn} data-testid="jwo-receive">Inward receipt</CustomButton>
          </Tooltip>
        )}
        {j.status === "sent" && (
          <Tooltip label={closeWhy} isDisabled={!closeWhy} shouldWrapChildren hasArrow>
            <CustomButton designType={3} onClick={() => setAsk("close")} isDisabled={!!closeWhy} style={btn} data-testid="jwo-close">Close</CustomButton>
          </Tooltip>
        )}
        {draft && may && <CustomButton designType={3} onClick={() => setAsk("cancel")} style={btn} data-testid="jwo-cancel">Cancel</CustomButton>}
        <CustomButton designType={3} onClick={() => navigate("/admin/manufacturing/job-work")} style={btn}>Close page</CustomButton>
      </ButtonsLayout>

      <ReasonDialog
        isOpen={ask === "receive"}
        title={`Inward receipt from ${j.supplierName}`}
        prompt={`${n(j.outside)} ${op.inUnit} are at the job worker. Only the good goes to QC${j.takesSorting ? "; the sorting goes on to the next process beside it" : ", then to the next process"}.`}
        placeholder="Note (optional; the challan number of the job worker)"
        confirmLabel="Receive"
        colorScheme="blue"
        minLength={0}
        validate={() => (rcv.good === "" || rcvGood < 0 || rcvSorting < 0 || (rcv.more && !rcvKept) ? `How many good ${op.outUnit} came back?` : rcvKept > outMakes ? `At most ${n(outMakes)} ${op.outUnit} can come back` : "")}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => {
          const res = await apiClient.post(`/job-work/${id}/receive`, { good: rcvGood, ...(j.takesSorting ? { sorting: rcvSorting } : {}), ...(rcv.more ? { waste: 0 } : { back: j.outside }), note: note || null });
          setAsk(null);
          if (res?.data) setJ(res.data);
        }}
      >
        <SimpleGrid columns={j.takesSorting ? 3 : 2} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>{`Good (${op.outUnit})`}</CustomFormLabel><CustomInput type="number" value={rcv.good} onChange={(e) => setRcv((x) => ({ ...x, good: e.target.value }))} data-testid="jwo-good" /></FormControl>
          {j.takesSorting && <FormControl><CustomFormLabel>{`Sorting (${op.outUnit})`}</CustomFormLabel><CustomInput type="number" value={rcv.sorting ?? ""} onChange={(e) => setRcv((x) => ({ ...x, sorting: e.target.value }))} data-testid="jwo-sorting" /></FormControl>}
          <FormControl><CustomFormLabel>{`Waste (${op.outUnit})`}</CustomFormLabel><CustomInput value={rcv.good !== "" && rcvWaste >= 0 ? n(rcvWaste) : "-"} isReadOnly data-testid="jwo-waste" /></FormControl>
        </SimpleGrid>
        <Checkbox size="sm" isChecked={rcv.more} onChange={(e) => setRcv((x) => ({ ...x, more: e.target.checked }))} mb={2} data-testid="jwo-more">More is still to come back</Checkbox>
      </ReasonDialog>
      <ReasonDialog
        isOpen={ask === "close"}
        title={`Close ${j.number}?`}
        prompt={`${n(j.received.good)} good${j.received.sorting ? `, ${n(j.received.sorting)} sorting` : ""} and ${n(j.received.waste)} waste ${op.outUnit} came back. What of its material was not used comes back where it went from: the store, the floor, or work in process.`}
        placeholder="Note (optional)"
        confirmLabel="Close"
        colorScheme="blue"
        minLength={0}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => { const res = await apiClient.post(`/job-work/${id}/close`, { note: note || null }); setAsk(null); if (res?.data) setJ(res.data); }}
      />
      <ReasonDialog
        isOpen={ask === "cancel"}
        title={`Cancel ${j.number || "this draft"}?`}
        placeholder="Why it is cancelled"
        confirmLabel="Cancel it"
        onClose={() => setAsk(null)}
        onConfirm={async (reason) => { const res = await apiClient.post(`/job-work/${id}/cancel`, { reason }); setAsk(null); if (res?.data) setJ(res.data); }}
      />
    </Box>
  );
}
