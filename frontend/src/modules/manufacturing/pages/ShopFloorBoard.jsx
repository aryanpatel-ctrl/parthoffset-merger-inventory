import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { ExpectedField } from "../components/Expected";
import { useNavigate, useParams } from "react-router-dom";
import { Box, Checkbox, Flex, FormControl, HStack, Link, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Skeleton, Tag, Text, Tooltip } from "@chakra-ui/react";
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
import { StatusBadge } from "../../../shared/list/StatusParts";
import { floorStateColour, PRIORITY_WORDS, WO_TABS } from "../woWords";
import JobWorkDialog from "../components/JobWorkDialog";
import JobWorkerOptions from "../components/JobWorkerOptions";
import { dayIn } from "../../../utils/companyTime";

const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
const JWO_WORDS = { draft: "Draft", sent: "Challan sent", closed: "Closed" };
const addDays = (d, k) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + k); return x.toISOString().slice(0, 10); };
const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const today = () => dayIn();
const FIRST_SHEET = { waiting: "First sheet: waiting for QC", approved: "First sheet: passed QC", rejected: "First sheet: failed QC" };
// A click on one of these inside a card is its own; anywhere else on the card opens the operation
const OWN_CLICK = "button, select, input, a, label, [role='menuitem']";

/** A card's in-process QC in words, once it is started: its first sheet, then its lots (waiting, accepted, held, rework, rejected) */
const qcWords = (qc, unit, started) => {
  if (!qc || !started) return [];
  const out = [];
  if (FIRST_SHEET[qc.firstSheet]) out.push({ text: FIRST_SHEET[qc.firstSheet], colour: qc.firstSheet === "approved" ? "green.700" : qc.firstSheet === "rejected" ? "red.600" : "orange.600" });
  if (qc.lots) {
    const parts = [qc.pending && `${n(qc.pending)} waiting`, qc.accepted && `${n(qc.accepted)} accepted`, qc.held && `${n(qc.held)} held`, qc.rework && `${n(qc.rework)} rework`, qc.rejected && `${n(qc.rejected)} rejected`].filter(Boolean);
    if (parts.length) out.push({ text: `QC: ${parts.join(", ")} ${unit}`, colour: qc.pending ? "orange.600" : "green.700" });
  }
  return out;
};

/** An operation's tools in one line: each by its number, but many of a kind (13 emboss blocks) counted: "Emboss: 1 of 13 ready" */
const toolsLine = (tools) => [...new Set(tools.map((t) => t.label))].map((label) => {
  const own = tools.filter((t) => t.label === label);
  if (own.length <= 2) return own.map((t) => `${label}: ${t.says}`).join(", ");
  return `${label}: ${own.filter((t) => t.ready).length} of ${own.length} ready`;
}).join(", ");

/**
 * One work order on the Shop Floor (owner 2026-12-25: the Schedule Board is merged into it): its operations as cards in
 * their sequence, left to right, each saying where it stands and showing only its next button. To place: where it runs
 * (a machine and its shift, by hand, or a job worker with its send and return days; that day's other work on the
 * machine shown), Place. Placed: Release (its own checks on hover), Take off. Released: Send for material issue, Open
 * operation, Back to scheduling while nothing is started or asked. The sheets' operations come first; after Blanking every
 * sales order has its own row of cards and goes on by itself (owner 2026-12-28), placed or released together when asked. On the floor: its machine, operator, good and waste,
 * pause and in-process QC. Clicking a card (not one of its buttons) opens its operation, where it is started, recorded,
 * checked and finished
 */
export default function ShopFloorBoard() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [plan, setPlan] = useState(null);
  const [wo, setWo] = useState(null);
  const [floor, setFloor] = useState(null);
  const [form, setForm] = useState({});
  const [days, setDays] = useState({});
  const [backOp, setBackOp] = useState(null);
  const [jwFor, setJwFor] = useState(null);
  // The card being placed (owner 2026-12-25: Place asks In house or Job work first, then where and when)
  const [placing, setPlacing] = useState(null);
  // Placed the same way for the other sales orders too
  const [forAll, setForAll] = useState(true);

  const load = useCallback(() => Promise.all([
    apiClient.get(`/work-order/${id}/schedule`).then((res) => setPlan(res.data)),
    apiClient.get(`/work-order/${id}`).then((res) => setWo(res.data)),
    apiClient.get(`/shop-floor/board/${id}`).then((res) => setFloor(res.data)),
  ]).catch(() => setPlan(false)), [id]);
  useEffect(() => { load(); }, [load]);

  const may = hasPermission("jobcardgenerate_update");
  const formOf = (op) => {
    const f = form[op.seq] || {};
    // Offered first: a shift still running today; after the last one has ended, tomorrow's first (a past shift is refused)
    const shifts = plan?.shifts || [];
    const now = new Date().toTimeString().slice(0, 5);
    const open = shifts.find((s) => String(s.endsAt).slice(0, 5) <= String(s.startsAt).slice(0, 5) || String(s.endsAt).slice(0, 5) > now);
    const date = f.date || (open || !shifts.length ? today() : addDays(today(), 1));
    return {
      mode: f.mode || op.modes[0],
      machineId: f.machineId ?? (idOf(op.machines.find((m) => m.minutes && !m.why) ?? op.machines.find((m) => m.minutes) ?? op.machines[0]) || ""),
      jobWorkerId: f.jobWorkerId ?? (idOf(op.jobWorkers.find((m) => m.does)) || ""),
      date,
      shiftId: f.shiftId ?? (idOf((date === today() && open) || shifts[0]) || ""),
      sendDate: f.sendDate || today(),
      returnDate: f.returnDate || addDays(today(), 2),
    };
  };

  // The board of each day a card is being placed on: what else runs on its machine (or by hand) that day
  const wanted = plan && plan.canPlace ? [...new Set(plan.operations.filter((o) => !o.slot).map((o) => formOf(o)).filter((f) => f.mode === "machine").map((f) => f.date))] : [];
  const wantedKey = wanted.join(",");
  useEffect(() => {
    wantedKey.split(",").filter((d) => d && !days[d]).forEach((d) => {
      apiClient.get(`/work-order/schedule-board?date=${d}`).then((res) => setDays((x) => ({ ...x, [d]: res.data }))).catch(() => {});
    });
  }, [wantedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (plan === false) return <Text p={4} fontSize="sm">This work order could not be read.</Text>;
  if (!plan || !wo || !floor) return <Skeleton h="200px" m={4} />;

  const woOp = (seq) => (wo.operations || []).find((o) => o.seq === seq) || {};
  const setF = (seq, patch) => setForm((x) => ({ ...x, [seq]: { ...(x[seq] || {}), ...patch } }));
  const reload = async (res) => { if (res?.data) { setForm({}); setDays({}); await load(); } };
  /** The same process of the other sales orders, those `ok` */
  const siblings = (op, ok) => {
    const mine = woOp(op.seq);
    if (!mine.orderId) return [];
    return plan.operations.filter((o) => o.seq !== op.seq && woOp(o.seq).orderId && woOp(o.seq).planSeq === mine.planSeq && ok(o));
  };
  /** One after the other: those that went stay, the first refused is said */
  const each = async (list, post) => { let res = null; for (const o of list) res = await post(o); return res; };
  const others = (op) => siblings(op, (o) => !o.slot && !o.placeWhy);
  const place = async (op) => {
    const f = formOf(op);
    const body = f.mode === "outside"
      ? { mode: "outside", machineId: f.jobWorkerId, sendDate: f.sendDate, returnDate: f.returnDate }
      : { mode: f.mode, machineId: f.mode === "machine" ? f.machineId : null, shiftId: f.shiftId, date: f.date };
    const list = [op, ...(forAll ? others(op) : [])];
    const where = f.mode === "outside" ? "at the job worker" : "in house";
    const res = await act(() => each(list, (o) => apiClient.post(`/work-order/${id}/schedule/${o.seq}`, body)), list.length > 1 ? `${woOp(op.seq).process} placed ${where} for ${list.length} sales orders` : `Operation ${op.seq} placed ${where}`, list.length > 1 ? "Not all placed" : `Operation ${op.seq} not placed`);
    if (res?.data) setPlacing(null);
    if (res?.data || list.length > 1) reload({ data: true });
  };
  const takeOff = async (op) => reload(await act(() => apiClient.post(`/work-order/${id}/schedule/${op.seq}/take-off`, {}), `Operation ${op.seq} taken off`, "Not taken off"));
  const release = async (op) => reload(await act(() => apiClient.post(`/work-order/${id}/release/${op.seq}`, {}), `Operation ${op.seq} released`, `Operation ${op.seq} not released`));
  const releasable = (op) => siblings(op, (o) => o.slot && !o.released && !(o.releaseWhy || []).length);
  const releaseAll = async (op) => {
    const list = [op, ...releasable(op)];
    await act(() => each(list, (o) => apiClient.post(`/work-order/${id}/release/${o.seq}`, {})), `${woOp(op.seq).process} released for ${list.length} sales orders`, "Not all released");
    reload({ data: true });
  };
  const openOp = (op) => navigate(`/admin/manufacturing/shop-floor/${id}/${op.seq}`);
  const askIssue = async (op) => reload(await act(() => apiClient.post(`/work-order/${id}/issue-request/${op.seq}`, {}), `Material issue asked for ${op.label}`, "Not asked"));

  // Why a card's Place is greyed (said on hover): the work order not ready, no right, before what it follows, no shift
  const placeWhy = (op) => {
    if (!may) return "You do not have the right to change a Work Order";
    if (plan.placeWhy) return plan.placeWhy;
    const first = op.after.map((a) => plan.operations.find((o) => o.seq === a)).find((o) => o && !o.slot);
    if (first) return `Place operation ${first.seq} (${first.label}) first`;
    // The ones before it finished and passed QC first (owner 2026-12-25)
    if (op.placeWhy) return op.placeWhy;
    const f = formOf(op);
    if (f.mode !== "outside" && !(plan.shifts || []).length) return "This plant has no shifts: add them in Master › Shifts";
    if (f.mode === "machine" && !f.machineId) return "Choose a machine";
    if (f.mode === "machine") { const m = op.machines.find((x) => idOf(x) === f.machineId); if (m?.why) return m.why; }
    if (f.mode === "outside" && !f.jobWorkerId) return "Choose the job worker";
    return "";
  };
  // What else is on the chosen machine the chosen day; by hand nothing is shared, so nothing is listed (owner 2026-12-27)
  const thatDay = (op) => {
    const f = formOf(op);
    const board = days[f.date];
    if (f.mode !== "machine" || !board) return [];
    // Only what still holds the machine's time: a finished one no longer does (the day's board sends those too, for By machine)
    return (board.machines.find((m) => idOf(m) === f.machineId)?.slots || []).filter((s) => !s.done);
  };

  const ops = plan.operations;
  const cardOf = (seq) => (floor.cards || []).find((c) => c.seq === seq) || {};
  const done = (floor.cards || []).filter((c) => c.tab === "done").length;
  const ends = ops.map((o) => o.slot && (o.slot.mode === "outside" ? o.slot.returnDate : o.slot.date)).filter(Boolean).map((d) => String(d).slice(0, 10)).sort().at(-1);
  const late = ends && plan.dueDate && ends > String(plan.dueDate).slice(0, 10);
  const mayRelease = hasPermission("workOrder_release");
  const mayJw = hasPermission("workOrder_jobwork");
  const releaseWhy = (op) => (!mayRelease ? "You do not have the right to release a Work Order" : (op.releaseWhy || []).length ? `Not released yet:\n${op.releaseWhy.join("\n")}` : "");

  // One operation's card; the last of its row has no arrow after it
  const card = (op, last) => {
      const w = woOp(op.seq);
      const c = cardOf(op.seq);
      // Not placed, placed, then (released) where it stands on the shop floor
      const state = !op.slot ? "To place" : !op.released ? "Placed" : c.state || w.state || "Released";
      const colour = floorStateColour(state);
      const who = c.way === "job_work" ? "At the job worker" : c.operatorName || (c.givenTo ? `Sent to ${c.givenTo}` : "");
      const qc = qcWords(c.qc, c.outUnit, !!c.startedAt);
      const slips = w.issueRequests || [];
      // Taken off / back only from the end of the route (what comes after it goes first, as the server says)
      const nextPlaced = ops.some((o) => o.after.includes(op.seq) && o.slot);
      const nextReleased = ops.some((o) => o.after.includes(op.seq) && o.released);
      return (
        <Flex key={op.seq} align="stretch">
          <Box
            w="250px" borderWidth="1px" borderColor="#4C585B" borderLeftWidth="4px" borderLeftColor={colour} borderRadius="md" bg="white" fontSize="0.75rem"
            cursor="pointer" role="button" tabIndex={0} aria-label={`Open operation ${op.seq} ${op.label}`} _hover={{ boxShadow: "md" }} _focusVisible={{ outline: "2px solid #3699FF" }}
            onClick={(e) => { if (!e.target.closest(OWN_CLICK)) openOp(op); }}
            onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) openOp(op); }}
            data-testid={`sf-card-${op.seq}`} data-state={state}
          >
            <HStack justify="space-between" align="start" px={2} py={1} bg="gray.50" borderBottomWidth="1px" borderColor="gray.200" borderTopRightRadius="md">
              <Text fontWeight="bold">{op.seq}. {w.orderId ? w.process : op.label}</Text>
              <Tag size="sm" variant="solid" bg={colour} color="white" whiteSpace="normal" textAlign="right" data-testid={`sf-state-${op.seq}`}>{state}</Tag>
            </HStack>
            <Box px={2} py={1}>
              <Text>Takes {n(op.inQty)} {op.inUnit}{w.outQty ? `, gives ${n(w.outQty)} ${w.outUnit}` : ""}</Text>
              {op.tools.length > 0 && !c.startedAt && <Text color={op.tools.every((t) => t.ready) ? "green.700" : "orange.600"}>{toolsLine(op.tools)}</Text>}
              {op.slot ? (
                <Box mt={1} data-testid={`sb-slot-${op.seq}`}>
                  <Text fontWeight="semibold" data-testid={`sb-way-${op.seq}`}>{op.slot.mode === "outside" ? "Job work" : "In house"}: {op.slot.mode === "manual" ? op.slot.modeWord : (op.slot.mode === "outside" && (c.jobWork || []).at(-1)?.worker) || op.slot.machineName}</Text>
                  <Text>{whenOf(op.slot)}</Text>
                  {who && <Text>{who}</Text>}
                  {(c.good > 0 || c.sorting > 0 || c.scrap > 0 || c.waste > 0) && <Text data-testid={`sf-figures-${op.seq}`}>{n(c.good)} good{c.sorting > 0 ? `, ${n(c.sorting)} sorting` : ""}{c.scrap > 0 ? `, ${n(c.scrap)} scrap` : ""}, {n(c.waste)} waste {c.outUnit}</Text>}
                  {c.pause && <Text color="orange.600">{c.pause}</Text>}
                  {c.rejectedWhy && <Text color="red.600" data-testid={`sf-rejected-${op.seq}`}>First sheet: {c.rejectedWhy}</Text>}
                  {qc.map((q) => <Text key={q.text} color={q.colour} data-testid={`sf-qc-${op.seq}`}>{q.text}</Text>)}
                  {(c.jobWork || []).length > 0 && (
                    <HStack spacing={2} flexWrap="wrap">
                      {c.jobWork.map((j) => <Link key={idOf(j)} color="blue.500" onClick={() => navigate(`/admin/manufacturing/job-work/view/${idOf(j)}`)} data-testid={`sf-jwo-${op.seq}`}>{j.number || "Job work"} ({JWO_WORDS[j.status] || j.status})</Link>)}
                    </HStack>
                  )}
                  {op.released && slips.length > 0 && (
                    <HStack spacing={2} flexWrap="wrap">
                      {slips.map((r) => <Link key={idOf(r)} color="blue.500" onClick={() => navigate(`/admin/manufacturing/material-issue/${idOf(r)}`)} data-testid={`sb-slip-${op.seq}`}>{r.number} ({r.status.replace(/_/g, " ")})</Link>)}
                    </HStack>
                  )}
                  <HStack mt={1} spacing={1} flexWrap="wrap" rowGap={1}>
                    {!op.released && (
                      <Tooltip label={<Box whiteSpace="pre-line">{releaseWhy(op)}</Box>} isDisabled={!releaseWhy(op)} shouldWrapChildren hasArrow>
                        <CustomButton onClick={() => release(op)} isLoading={busy} isDisabled={!!releaseWhy(op)} style={btn} data-testid={`sb-release-${op.seq}`}>Release</CustomButton>
                      </Tooltip>
                    )}
                    {!op.released && !releaseWhy(op) && releasable(op).length > 0 && (
                      <CustomButton designType={3} onClick={() => releaseAll(op)} isLoading={busy} style={btn} data-testid={`sb-release-all-${op.seq}`}>{`Release all ${releasable(op).length + 1} orders`}</CustomButton>
                    )}
                    {!op.released && may && !nextPlaced && <CustomButton designType={3} onClick={() => takeOff(op)} isLoading={busy} style={btn} data-testid={`sb-take-off-${op.seq}`}>Take off</CustomButton>}
                    {/* Its store material asked from the store (a draft issue slip); one kept on the floor shows no button; one at
                        a job worker neither: its material goes on the job work challan (owner 2026-12-25) */}
                    {op.released && op.slot.mode !== "outside" && w.usesStore && (!w.issueWhy || !slips.length) && (
                      <Tooltip label={w.issueWhy || (!may ? "You do not have the right to change a Work Order" : "")} isDisabled={!w.issueWhy && may} shouldWrapChildren hasArrow>
                        <CustomButton onClick={() => askIssue(op)} isLoading={busy} isDisabled={!!w.issueWhy || !may} style={btn} data-testid={`sb-ask-issue-${op.seq}`}>Send for material issue</CustomButton>
                      </Tooltip>
                    )}
                    {/* Placed at a job worker: its job work order is where it goes on (once made, from the operation) */}
                    {/* At a job worker: Make job work (a draft with the sheets ready and its material from the store), then
                        Open job work while one is open; in house: Open operation */}
                    {op.released && op.slot.mode === "outside" && (c.jobWork || []).some((j) => !["closed", "cancelled"].includes(j.status))
                      ? <CustomButton designType={3} onClick={() => navigate(`/admin/manufacturing/job-work/view/${idOf(c.jobWork.filter((j) => !["closed", "cancelled"].includes(j.status)).at(-1))}`)} style={btn} data-testid={`sf-open-jwo-${op.seq}`}>Open job work</CustomButton>
                      // Its job work came back and is closed: the operation's page is next (Finish, or another order for what is left)
                      : op.released && op.slot.mode === "outside" && !c.finishedAt && (c.jobWork || []).some((j) => j.status === "closed")
                        ? <CustomButton onClick={() => openOp(op)} style={btn} data-testid={`sb-open-${op.seq}`}>Open operation</CustomButton>
                      : op.released && op.slot.mode === "outside" && !c.finishedAt
                        ? (
                          <Tooltip label={!mayJw ? "You do not have the right to make job work" : ""} isDisabled={mayJw} shouldWrapChildren hasArrow>
                            <CustomButton onClick={() => setJwFor(op.seq)} isDisabled={!mayJw} style={btn} data-testid={`sf-make-jwo-${op.seq}`}>Make job work</CustomButton>
                          </Tooltip>
                        )
                        : op.released && <CustomButton designType={3} onClick={() => openOp(op)} style={btn} data-testid={`sb-open-${op.seq}`}>Open operation</CustomButton>}
                    {op.released && mayRelease && !nextReleased && !w.run && !slips.some((r) => r.status !== "cancelled") && (
                      <CustomButton designType={3} onClick={() => setBackOp(op)} style={btn} data-testid={`sb-back-${op.seq}`}>Back to scheduling</CustomButton>
                    )}
                  </HStack>
                </Box>
              ) : plan.canPlace && op.placeWhy ? (
                // Waits for the ones before it: no form yet, the greyed Place says why on hover
                <Box mt={1}>
                  <Tooltip label={op.placeWhy} shouldWrapChildren hasArrow>
                    <CustomButton isDisabled style={btn} data-testid={`sb-place-${op.seq}`}>Place</CustomButton>
                  </Tooltip>
                </Box>
              ) : plan.canPlace ? (
                <Box mt={1}>
                  <Tooltip label={may ? "" : "You do not have the right to change a Work Order"} isDisabled={may} shouldWrapChildren hasArrow>
                    <CustomButton onClick={() => { setForAll(true); setPlacing(op.seq); }} isDisabled={!may} style={btn} data-testid={`sb-place-${op.seq}`}>Place</CustomButton>
                  </Tooltip>
                </Box>
              ) : (
                <Tooltip label={plan.placeWhy} isDisabled={!plan.placeWhy} hasArrow><Text mt={1} color="gray.500">Not placed</Text></Tooltip>
              )}
              {op.after.length > 0 && <Text mt={1} color="gray.600">After {op.after.map((a) => `${a} ${woOp(a).process || ""}`.trim()).join(", ")}</Text>}
              {c.finishedAt ? <Text color="gray.600">Finished {formatDate(c.finishedAt)}</Text> : c.startedAt ? <Text color="gray.600">Started {formatDate(c.startedAt)}</Text> : null}
            </Box>
          </Box>
          {!last && <Flex align="center" px={1} color="gray.500" fontSize="lg" aria-hidden>→</Flex>}
        </Flex>
      );
  };
  // After Blanking: a row for each sales order (owner 2026-12-28)
  const lanes = (wo.orders || []).map((o) => ({ ...o, ops: ops.filter((x) => woOp(x.seq).orderId === o.orderId) })).filter((o) => o.ops.length);

  return (
    <Box data-testid="shop-floor-board">
      <Helmet><title>{`Shop Floor ${plan.number} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 6 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Work Order</CustomFormLabel>
              <HStack flexWrap="wrap" spacing={2}><Link fontSize="0.8rem" fontWeight="semibold" color="blue.500" whiteSpace="nowrap" onClick={() => navigate(`/admin/work-order/view/${id}`)} data-testid="sf-wo-link">{plan.number}</Link>
                <Box flexShrink={0}><StatusBadge tabs={WO_TABS} status={plan.status} /></Box></HStack></FormControl>
            <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Product</CustomFormLabel><CustomInput value={plan.productName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>To make (pcs)</CustomFormLabel><CustomInput value={n(plan.targetQty)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Due</CustomFormLabel><CustomInput value={formatDate(plan.dueDate)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Priority</CustomFormLabel><CustomInput value={PRIORITY_WORDS[plan.priority] || plan.priority} isReadOnly /></FormControl>
            <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Customer</CustomFormLabel><CustomInput value={floor.wo?.clientName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Placed</CustomFormLabel><CustomInput value={`${plan.placed} of ${ops.length}`} isReadOnly data-testid="sb-placed" /></FormControl>
            <ExpectedField forecast={floor.forecast} gridColumn={{ lg: "span 3" }} />
            <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Ends</CustomFormLabel>
              <CustomInput value={ends ? `${formatDate(ends)}${!ops.every((o) => o.slot) ? " so far" : late ? ", after the due day" : ""}` : "-"} isReadOnly color={late ? "red.600" : undefined} data-testid="sb-ends" /></FormControl>
            <FormControl><CustomFormLabel>Operations done</CustomFormLabel><CustomInput value={`${done} of ${ops.length}`} isReadOnly data-testid="sf-done" /></FormControl>
          </SimpleGrid>
        </SectionLayout>

        {/* The operations in their sequence, left to right (owner 2026-12-25: by sequence, not by status) */}
        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Operations</Text>
        <Box pb={2}>
          <Flex align="stretch" flexWrap="wrap" rowGap={3} data-testid="sf-board">
            {ops.filter((o) => !woOp(o.seq).orderId).map((op, i, row) => card(op, i === row.length - 1))}
          </Flex>
          {lanes.map((o) => (
            <Box key={o.orderId} mt={3} data-testid={`sf-lane-${o.sobNumber}`}>
              <Text fontSize="0.8rem" mb={1}><b>{o.sobNumber}</b> {[o.productName, o.clientName, `${n(o.quantity)} pcs`, `${n(o.ups)} UPS`].filter(Boolean).join(" · ")}</Text>
              <Flex align="stretch" flexWrap="wrap" rowGap={3}>{o.ops.map((op, i) => card(op, i === o.ops.length - 1))}</Flex>
            </Box>
          ))}
        </Box>
      </FormLayout>

      <ButtonsLayout>
        <CustomButton designType={3} onClick={() => navigate("/admin/manufacturing/shop-floor")} style={btn} data-testid="sf-close">Close</CustomButton>
      </ButtonsLayout>

      {/* Place (owner 2026-12-25): In house (a machine, or by hand, a day and shift) or Job work (a job worker, sent and back) */}
      <PlaceDialog
        op={ops.find((o) => o.seq === placing) || null}
        f={placing ? formOf(ops.find((o) => o.seq === placing)) : null}
        shifts={plan.shifts || []}
        setF={(patch) => setF(placing, patch)}
        thatDay={placing ? thatDay(ops.find((o) => o.seq === placing)) : []}
        why={placing ? placeWhy(ops.find((o) => o.seq === placing)) : ""}
        busy={busy}
        others={placing ? others(ops.find((o) => o.seq === placing)).length : 0}
        forAll={forAll}
        setForAll={setForAll}
        onPlace={() => place(ops.find((o) => o.seq === placing))}
        onClose={() => setPlacing(null)}
      />

      {jwFor !== null && <JobWorkDialog isOpen onClose={() => setJwFor(null)} woId={id} seq={jwFor} />}

      <ReasonDialog
        isOpen={!!backOp}
        title={backOp ? `Take operation ${backOp.seq} (${backOp.label}) back to scheduling?` : ""}
        prompt="Its slot stays on the board, to change or release again from this card. Say why."
        placeholder="e.g. The press is down for a day"
        confirmLabel="Back to scheduling"
        closeLabel="Back"
        onClose={() => setBackOp(null)}
        onConfirm={async (reason) => {
          const res = await act(() => apiClient.post(`/work-order/${id}/unrelease/${backOp.seq}`, { reason }), `Operation ${backOp.seq} is back to scheduling`, "Not taken back");
          setBackOp(null);
          reload(res);
        }}
      />
    </Box>
  );
}

/** When a placed operation runs: its day and shift (and the machine's time), or the days it is away at the job worker */
function whenOf(slot) {
  if (slot.mode === "outside") return `Sent ${formatDate(slot.sendDate)}, back ${formatDate(slot.returnDate)}`;
  return [formatDate(slot.date), slot.shiftName, slot.mode === "machine" && slot.time, slot.minutes && (slot.runMinutes !== null && slot.runMinutes !== undefined ? `(${slot.minutes} min: ${slot.setupMinutes} setup + ${slot.runMinutes} run)` : `(${slot.minutes} min)`)].filter(Boolean).join(" ");
}

/**
 * Placing one card (owner 2026-12-25): first In house or Job work, then for in house its machine (or by hand when no
 * machine does it), day and shift with that day's other work on it; for job work its job worker and the days it is sent
 * and back. Any process may go to any job worker (owner 2026-12-27): those the master names for it are first in the list,
 * the first of them chosen; none named, it is chosen here. Placed in house it runs on the Shop Floor; at a job worker it
 * goes by Job Work (its draft made from the operation once the one before is finished)
 */
function PlaceDialog({ op, f, shifts, setF, thatDay, why, busy, others, forAll, setForAll, onPlace, onClose }) {
  if (!op || !f) return null;
  const houseMode = op.modes.includes("machine") ? "machine" : "manual";
  const outside = f.mode === "outside";
  const noWorker = !op.jobWorkers.length ? "No job worker yet: give a supplier the job work role in Master › Supplier" : "";
  return (
    <Modal isOpen onClose={onClose} size="md" isCentered>
      <ModalOverlay />
      <ModalContent data-testid="place-dialog">
        <ModalHeader fontSize="md">{`Place ${op.seq} ${op.label}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody fontSize="0.8rem">
          <FormControl mb={3}><CustomFormLabel>Where it runs</CustomFormLabel>
            <HStack spacing={2}>
              <CustomButton designType={outside ? 3 : undefined} onClick={() => setF({ mode: houseMode })} style={btn} data-testid="place-in-house">In house</CustomButton>
              <Tooltip label={noWorker} isDisabled={!noWorker} shouldWrapChildren hasArrow>
                <CustomButton designType={outside ? undefined : 3} onClick={() => setF({ mode: "outside" })} isDisabled={!!noWorker} style={btn} data-testid="place-job-work">Job work</CustomButton>
              </Tooltip>
            </HStack>
          </FormControl>
          {outside ? (
            <SimpleGrid columns={1} spacing={2}>
              <FormControl><CustomFormLabel>Job worker</CustomFormLabel>
                <Select size="sm" value={f.jobWorkerId} onChange={(e) => setF({ jobWorkerId: e.target.value })} aria-label="Job worker">
                  {!f.jobWorkerId && <option value="">Choose</option>}
                  <JobWorkerOptions workers={op.jobWorkers} label={op.label} />
                </Select></FormControl>
              <SimpleGrid columns={2} spacing={2}>
                <FormControl><CustomFormLabel>Sent</CustomFormLabel><CustomInput type="date" value={f.sendDate} min={today()} onChange={(e) => setF({ sendDate: e.target.value })} aria-label="Send day" /></FormControl>
                <FormControl><CustomFormLabel>Back</CustomFormLabel><CustomInput type="date" value={f.returnDate} min={f.sendDate} onChange={(e) => setF({ returnDate: e.target.value })} aria-label="Return day" /></FormControl>
              </SimpleGrid>
            </SimpleGrid>
          ) : (
            <SimpleGrid columns={1} spacing={2}>
              <FormControl><CustomFormLabel>Machine</CustomFormLabel>
                {f.mode === "machine" ? (
                  <Select size="sm" value={f.machineId} onChange={(e) => setF({ machineId: e.target.value })} aria-label="Machine">
                    {op.machines.map((m) => <option key={idOf(m)} value={idOf(m)} title={m.why || undefined}>{m.name}{m.minutes ? ` · ${m.minutes} min` : " · no speed"}{m.minutes && m.why ? (/ is down /.test(m.why) ? " · down" : " · cannot run this job") : ""}</option>)}
                  </Select>
                ) : <CustomInput value="By hand (no machine does it)" isReadOnly />}</FormControl>
              <SimpleGrid columns={2} spacing={2}>
                <FormControl><CustomFormLabel>Day</CustomFormLabel><CustomInput type="date" value={f.date} onChange={(e) => setF({ date: e.target.value })} aria-label="Day" /></FormControl>
                <FormControl><CustomFormLabel>Shift</CustomFormLabel>
                  <Select size="sm" value={f.shiftId} onChange={(e) => setF({ shiftId: e.target.value })} aria-label="Shift">
                    {shifts.map((s) => <option key={idOf(s)} value={idOf(s)}>{s.name} {String(s.startsAt).slice(0, 5)}–{String(s.endsAt).slice(0, 5)}</option>)}
                  </Select></FormControl>
              </SimpleGrid>
              {thatDay.length > 0 && (
                <Box data-testid="place-that-day">
                  <CustomFormLabel>Already on this machine that day</CustomFormLabel>
                  <Box maxH="150px" overflowY="auto" border="1px solid" borderColor="gray.200" borderRadius="md">
                    {thatDay.map((s) => (
                      <HStack key={`${s.woNumber}-${s.seq}`} px={2} py={1} spacing={3} fontSize="0.75rem" borderBottom="1px solid" borderColor="gray.100" _last={{ borderBottom: 0 }}>
                        <Text w="85px" flexShrink={0} color="gray.600">{s.time || "-"}</Text>
                        <Text w="105px" flexShrink={0}>{s.woNumber}</Text>
                        <Text>{s.label}</Text>
                      </HStack>
                    ))}
                  </Box>
                </Box>
              )}
            </SimpleGrid>
          )}
          {others > 0 && <Checkbox mt={3} size="sm" isChecked={forAll} onChange={(e) => setForAll(e.target.checked)} data-testid="place-for-all">{`Same for the other ${others} sales order${others > 1 ? "s" : ""}`}</Checkbox>}
        </ModalBody>
        <ModalFooter gap={2}>
          <CustomButton designType={3} onClick={onClose} style={btn}>Back</CustomButton>
          <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
            <CustomButton onClick={onPlace} isLoading={busy} isDisabled={!!why} style={btn} data-testid="place-confirm">{outside ? "Place at the job worker" : "Place in house"}</CustomButton>
          </Tooltip>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
