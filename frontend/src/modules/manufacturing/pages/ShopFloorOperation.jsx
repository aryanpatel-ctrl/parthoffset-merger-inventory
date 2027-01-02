import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { ExpectedField } from "../components/Expected";
import CustomerOk, { customerOkWhy } from "../components/CustomerOk";
import { Box, Button, FormControl, HStack, Link, Menu, MenuButton, MenuItem, MenuItemOption, MenuList, MenuOptionGroup, Select, SimpleGrid, Skeleton, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";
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
import OperatorPhone from "../components/OperatorPhone";
import QcPhotos from "../components/QcPhotos";
import { asksOf, manySamples, markWords, pointEmpty, pointFails } from "../qcPoints";
import { fetchStoredFile } from "../../../hooks/useStoredFile";
import JobWorkDialog from "../components/JobWorkDialog";
import SheetFlow from "../components/SheetFlow";
import { sheetFlowNext } from "../sheetFlowNext";
import { OperationDetails } from "../components/JobDetails";
import { floorStateColour, holdWords, jwoColour, STEP_PAGES } from "../woWords";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const idOf = (x) => x?._id ?? x?.id;
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const select = { size: "sm", fontSize: "0.8rem" };
const SEND_MORE = "Send more to the job worker";

/**
 * One operation on the Shop Floor (manufacturing step 8; the 40-page PDF pages 10-11). Started once its readiness
 * checks pass (its input there, its tools ready, its machine free; greyed with what is missing on hover): the machine,
 * the operator (the authorised ones first) and the shift; another machine than planned asks why. In house or outside is
 * decided on the Shop Floor, not here (owner 2026-12-25): one placed outside is greyed, saying so. Then Record
 * output (good and waste, waste with its reason; the material it used, the plan's share by default), Pause with a
 * downtime reason and Resume, Floor supply when the floor lacks its inks or glue, and Finish once the ones before it are
 * done (input left unused asks why). Each entry can be cancelled with why while it is not finished. In-process QC
 * (step 9): where the process asks it, First sheet QC before any output, and each entry inspected (accepted, held,
 * rework, rejected; held and rework checked again); only accepted goes on to the next operation. Rejected sheets are
 * decided (owner 2026-12-26): sorted good, used as is (with why), rework or scrap, with the cause; scrap is made up or
 * closed short on the Work Order. Material beyond the
 * plan (step 12; PDF pages 23, 26, 29): Extra material asked with why and approved (or rejected) by the extra-issue right,
 * its draft slip made for the store; Return unused back to the store (or quarantine, damaged); Handover to the next
 * operator or shift with the unused material counted, a difference waiting to be resolved (found or lost). Each output
 * entry is posted with a scan ID, so a second click posts nothing again. Since 2026-12-28 a machine step is Make Ready
 * (the sheets it uses, its plate or die, its first sheet), then Production, then one count as Good, Sorting and Scrap
 * that makes what went in; Blanking counts each sales order's pieces (components/SheetFlow.jsx)
 */
export default function ShopFloorOperation() {
  const { woId, seq } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { busy, act } = useDocAction();
  const [c, setC] = useState(null);
  const [ask, setAsk] = useState(null);
  const [start, setStart] = useState({ machineId: "", operatorId: "", shiftId: "", helperIds: [] });
  const [entry, setEntry] = useState({ run: "", good: "", wasteReason: "", uses: {} });
  const [pauseReason, setPauseReason] = useState("");
  const [shortReason, setShortReason] = useState("");
  const [cancelNo, setCancelNo] = useState(null);
  // In-process QC (step 9): the record being made (first sheet, a lot, a recheck)
  const [qc, setQc] = useState(null);
  // Machine down (step 11): its reason and fault
  const [down, setDown] = useState({ reason: "", fault: "" });
  // Step 12: an extra ask, its decision, unused material back, a handover and its resolution
  const [extra, setExtra] = useState({ mrLineId: "", quantity: "", entryNo: "" });
  const [decide, setDecide] = useState(null);
  const [back, setBack] = useState({});
  const [hand, setHand] = useState({ toOperatorId: "", toShiftId: "", meterReading: "", counts: {} });
  const [settle, setSettle] = useState(null);
  // Rejected sheets (owner 2026-12-26): QC's decision on a lot's rejected, and a decision taken back
  const [rej, setRej] = useState(null);
  const [undoDec, setUndoDec] = useState(null);

  // Sent here by the breakdown's Job work: opened once the operation is read
  const location = useLocation();
  const askedJobWork = useRef(!!location.state?.jobWork);
  const openJobWork = useRef(null);

  const load = useCallback(() => apiClient.get(`/shop-floor/${woId}/${seq}`).then((res) => setC(res.data)).catch(() => setC(false)), [woId, seq]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!c || !askedJobWork.current) return;
    askedJobWork.current = false;
    navigate(location.pathname, { replace: true, state: null });
    openJobWork.current?.();
  }, [c, navigate, location.pathname]);

  const may = hasPermission("workOrder_floor");
  const noRight = may ? "" : "You do not have the right to run the shop floor (workOrder_floor)";
  const mayQc = hasPermission("workOrder_qc");
  const noQcRight = mayQc ? "" : "You do not have the right to record in-process QC (workOrder_qc)";
  // Owner 2026-12-25: only the sheets run and the good are typed; the waste is worked out (what they make less the good)
  const used = useMemo(() => Math.max(0, Number(entry.run) || 0), [entry.run]);
  const entryWaste = useMemo(() => {
    if (!c) return 0;
    const made = c.op.outQty > 0 && c.op.inQty > 0 ? Math.floor(round((used * c.op.outQty) / c.op.inQty, 3)) : Math.floor(used);
    return made - (Number(entry.good) || 0);
  }, [c, used, entry.good]);

  if (c === false) return <Text p={4} fontSize="sm">This operation could not be read.</Text>;
  if (!c) return <Skeleton h="200px" m={4} />;

  const run = c.run;
  const op = c.op;
  const share = (m) => Math.max(0, Math.min(round((m.planned * used) / (op.inQty || 1), m.decimals), m.left));
  const usedOf = (m) => (entry.uses[m.mrLineId] ?? String(share(m)));
  const people = c.start.people || [];
  const planned = c.start.plannedMachineId;
  const differs = !!(planned && start.machineId && start.machineId !== planned);

  // Its first sheet is checked in the Start dialog when the process asks it (owner 2026-12-25): it starts once one passes
  const firstAtStart = !!c.qc?.firstSheetAtStart;
  const startPoints = c.qc?.template?.points || [];
  const openStart = () => {
    setStart({
      machineId: planned || c.start.machines[0]?._id || c.start.machines[0]?.id || "", operatorId: idOf(people.find((p) => !p.why)) || "", shiftId: c.start.plannedShiftId || "", helperIds: [],
      inspectorId: "", points: Object.fromEntries(startPoints.map((p) => [p.parameter, p.numeric ? "" : "Pass"])),
    });
    setAsk("start");
  };
  const startWhyNow = () => {
    if (!start.operatorId) return "Choose the operator";
    if (!firstAtStart) return "";
    if (!c.qc?.template) return c.qc?.why || "No QC template for its first sheet";
    if (!start.inspectorId) return "Choose who checks the first sheet";
    if (start.inspectorId === start.operatorId) return "The one who runs it does not check its first sheet: choose another inspector";
    const empty = startPoints.filter((p) => pointEmpty(p, start.points?.[p.parameter]));
    if (empty.length) return `Mark every check point: ${empty.map((p) => p.parameter).join(", ")}`;
    if (startPoints.some((p) => !p.numeric && pointFails(p, start.points?.[p.parameter]))) return "A check point failed: adjust the setup and check a new first sheet; it starts once one passes";
    return "";
  };
  // A scan ID for each entry dialog: the same entry posted twice (a double click) is posted once
  const openEntry = () => { setEntry({ run: String(c.inputLeft || ""), good: "", wasteReason: "", uses: {}, scanId: `UI-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }); setAsk("entry"); };
  const done = (res) => { setAsk(null); if (res?.data) setC(res.data); };
  const post = async (path, body) => {
    const res = await apiClient.post(`/shop-floor/${woId}/${seq}/${path}`, body);
    done(res);
    return res?.data;
  };

  const q = c.qc || {};
  // Lots are checked when the process asks it, and always when they come back from a job worker
  const asksQc = q.firstSheetNeeded || q.lotsNeeded || q.lotsChecked;
  const lotsQc = q.lotsChecked;
  const jw = c.jobWork || {};
  const atJobWorker = run?.way === "job_work";
  const mayJw = hasPermission("workOrder_jobwork");
  const jwWhy = (mayJw ? "" : "You do not have the right to make job work orders (workOrder_jobwork)") || jw.why
    || (!atJobWorker && !jw.planned && !(jw.workers || []).length ? "No job worker yet: give a supplier the job work role in Master › Supplier" : "") || "";
  const showJw = !!(jw.planned || jw.downtimeId || atJobWorker) && run?.status !== "done";
  const mayDown = hasPermission("workOrder_downtime");
  const downWhy = (mayDown ? "" : "You do not have the right to record machine breakdowns (workOrder_downtime)") || c.downtime?.why || "";
  const lotOf = (no) => (q.lots || []).find((l) => l.entryNo === no);
  const qcWhy = noQcRight || q.why || "";
  const openQc = (kind, entryNo = null, from = null, more = {}) => {
    const lot = entryNo ? (more.lots || q.lots || []).find((l) => l.entryNo === entryNo) : null;
    const left = !lot ? 0 : kind === "lot" ? lot.pending : (from || (lot.held > 0 ? "held" : "rework")) === "held" ? lot.held : lot.rework;
    setQc({
      kind, entryNo, from: kind === "recheck" ? from || (lot.held > 0 ? "held" : "rework") : null, inspectorId: idOf((q.inspectors || []).find((p) => !p.why)) || "",
      points: Object.fromEntries((q.template?.points || []).map((p) => [p.parameter, p.numeric ? "" : "Pass"])),
      photos: [],
      quantity: left, accepted: String(left), held: "0", rework: "0", rejected: "0", sorting: (kind === "lot" && lot?.sortingPending) || 0, sortingRejected: "", finalScrap: "", cause: "", holdReason: "", thenJobWork: !!more.thenJobWork,
    });
  };
  // Machine down: job work asks QC of what was made first, each lot, then opens (owner 2026-12-27)
  const lotWaits = (l) => l.pending > 0 || l.sortingPending > 0;
  const lotToCheck = (from) => (jw.downtimeId && !atJobWorker ? (from?.lots || []).find(lotWaits) : null);
  const goJobWork = (from = q) => {
    const lot = lotToCheck(from);
    if (lot) openQc("lot", lot.entryNo, null, { lots: from.lots, thenJobWork: true });
    else setAsk("jobwork");
  };
  const goJwWhy = jwWhy || (lotToCheck(q) && qcWhy ? `QC first: ${n(lotToCheck(q).pending)} wait for QC. ${qcWhy}` : "");
  openJobWork.current = () => { if (!goJwWhy) goJobWork(); };
  // QC decides each time (no settings): by default all the rejected scrapped, changed by QC
  const decWhy = noQcRight || q.decideWhy || "";
  const openRej = (entryNo) => {
    const lot = lotOf(entryNo);
    setRej({ entryNo, sorted: "0", useAsIs: "0", rework: "0", scrap: String(lot?.rejected || 0), scrapFinal: "", cause: "", concession: "" });
  };
  const rejLeft = rej ? lotOf(rej.entryNo)?.rejected || 0 : 0;
  const rejCause = rej ? (c.reasons.qcCause || []).find((r) => r.code === rej.cause) : null;
  const qcLeft = (() => {
    if (!qc || qc.kind === "first_sheet") return 0;
    const lot = lotOf(qc.entryNo);
    if (!lot) return 0;
    return qc.kind === "lot" ? lot.pending : qc.from === "held" ? lot.held : lot.rework;
  })();
  // What QC rejects of a count is this process's scrap at once: its cause is asked here (owner 2026-12-31)
  // Of what QC rejects (good and sorting), how many are final scrap: the rest is reusable waste, good for a setting (owner 2027-01-01)
  const qcSplits = !!qc && qc.kind === "lot" && !!q.rejectsToScrap && !!c.flow?.count.scrap;
  const qcRejected = qc ? (Number(qc.rejected) || 0) + (Number(qc.sortingRejected) || 0) : 0;
  const qcFinal = qc ? Number(qc.finalScrap) || 0 : 0;
  const askCause = !!qc && qc.kind !== "first_sheet" && !!q.rejectsToScrap && Number(qc.rejected) > 0;
  const qcFail = qc && (q.template?.points || []).some((p) => pointFails(p, qc.points[p.parameter]));
  const startWhy = noRight || (c.startWhy || []).join("\n");
  const recordWhy = noRight || c.recordWhy || "";
  const finishWhy = noRight || c.finishWhy || "";
  const supplyWhy = noRight || c.floorSupply?.why || "";
  const mt = c.material || { extras: [], unused: [], handovers: [] };
  const mayExtra = hasPermission("workOrder_extra_issue");
  const noExtraRight = mayExtra ? "" : "You do not have the right to approve extra material or resolve handovers (workOrder_extra_issue)";
  const askWhy = noRight || mt.askWhy || "";
  const returnWhy = noRight || mt.returnWhy || "";
  const handWhy = noRight || mt.handoverWhy || "";
  const perOrder = c.entries.some((e) => e.sobNumber);
  const anySheets = c.entries.some((e) => e.sorting > 0 || e.scrap > 0);
  const showSheets = c.flow?.count.sorting || anySheets;
  const anyExtra = c.materials.some((m) => m.extra > 0);
  const openExtra = () => { setExtra({ mrLineId: c.materials[0]?.mrLineId || "", quantity: "", entryNo: "" }); setAsk("extra"); };
  const openBack = () => { setBack(Object.fromEntries(mt.unused.map((u) => [u.mrLineId, { quantity: "", to: "stock" }]))); setAsk("return"); };
  const openHand = () => {
    setHand({ toOperatorId: "", toShiftId: run?.shiftId ? idOf({ id: run.shiftId }) : "", meterReading: "", counts: Object.fromEntries(mt.unused.map((u) => [u.mrLineId, String(round(u.unused + u.disputed, u.decimals))])) });
    setAsk("handover");
  };
  const floorSupply = async () => {
    const res = await act(() => apiClient.post(`/shop-floor/${woId}/${seq}/floor-supply`, {}), "Floor supply asked of the store", "Floor supply not asked");
    if (res?.data) setC(res.data);
  };

  const resume = async () => { const res = await act(() => apiClient.post(`/shop-floor/${woId}/${seq}/resume`, {}), `${op.label} running again`, "Not resumed"); if (res?.data) setC(res.data); };
  const open = run && run.status !== "done";
  const canFinish = open && !finishWhy;
  const returnable = run && !atJobWorker && mt.unused.length > 0 && (run.status !== "done" || !mt.returnWhy);
  // The next step: one button
  // Placed at a job worker on the Shop Floor: its next step is the job work draft (once the one before is finished)
  const plannedOut = !!jw.planned && !run;
  const downOpen = c.downtime?.open || null;
  // A lot waits for QC and nothing more is ready to record (or it comes from a job worker): QC is the next step (owner 2026-12-25)
  const qcLot = lotsQc ? (q.lots || []).find(lotWaits) : null;
  // The operator finished it on their phone: what is left is QC's
  const withQc = !!run?.operatorDoneAt && run.status !== "done";
  const qcNext = !!qcLot && open && (atJobWorker || withQc || !(Number(c.inputLeft) > 0));
  // Rejected sheets wait for QC's decision: the next step once nothing more is to record (owner 2026-12-26)
  const rejLot = lotsQc && !qcLot ? (q.lots || []).find((l) => l.rejected > 0 && !(l.held > 0) && !(l.rework > 0)) : null;
  const rejNext = !!rejLot && open && (atJobWorker || withQc || !(Number(c.inputLeft) > 0));
  // Held or in rework, and nothing more to record: they are checked again next
  const againLot = lotsQc && !qcLot ? (q.lots || []).find((l) => l.held > 0 || l.rework > 0) : null;
  const againNext = !!againLot && open && (atJobWorker || withQc || !(Number(c.inputLeft) > 0));
  const again = againNext ? { label: `Check again (entry ${againLot.entryNo})`, why: qcWhy, go: () => openQc("recheck", againLot.entryNo), testId: "op-qc-again-next" } : null;
  // Paused (its machine down) with nothing left to run here: it need not wait for the repair (owner's WO-2026-0060). What
  // is next is QC, then its job work order closed, then Finish
  const allRun = run?.status === "paused" && !run.countDue && !(Number(c.inputLeft) > 0);
  const openJwo = (jw.orders || [])[0];
  const sendMore = atJobWorker && open && !openJwo && showJw && Number(jw.stillToRun) > 0;
  // Make Ready, Production and the count come first; then what is QC's or the finish, as before
  const stepAct = async (path, body) => { const res = await act(() => apiClient.post(`/shop-floor/${woId}/${seq}/${path}`, body), null, "Not done"); if (res?.data) setC(res.data); };
  const flowNext = sheetFlowNext({ c, noRight, noQcRight, post: stepAct, ask: setAsk, firstSheet: { label: "First sheet QC", why: qcWhy, go: () => openQc("first_sheet"), testId: "op-qc-first-sheet" } });
  const inFlow = !!c.flow?.phase && c.flow.phase !== "counted";
  // Its order is on hold (owner 2027-01-02): who runs it has stopped, said once; then it waits for the order to be resumed
  const holdWhy = noRight || c.hold?.why || "";
  const holdStopped = async () => { const res = await act(() => apiClient.post(`/shop-floor/${woId}/${seq}/hold-stopped`, {}), `${op.label} stopped`, "Not done"); if (res?.data) setC(res.data); };
  const primary = c.hold?.needsStop ? { label: "Stopped", why: noRight, go: holdStopped, testId: "op-hold-stopped", busy: true }
    : flowNext ? flowNext : plannedOut ? { label: "Make job work draft", why: goJwWhy, go: () => goJobWork(), testId: "op-job-work-make" }
    : !run ? { label: !c.flow ? "Start" : c.flow.makeReadyNeeded && (planned || q.firstSheetNeeded) ? "Start Make Ready" : "Start Production", why: startWhy, go: openStart, testId: "op-start" }
    : inFlow && run.status === "paused" && !downOpen ? { label: "Resume", why: holdWhy, go: resume, testId: "op-resume", busy: true }
    : open && !allRun && !inFlow && q.firstSheetNeeded && q.firstSheet !== "approved" ? { label: "First sheet QC", why: qcWhy, go: () => openQc("first_sheet"), testId: "op-qc-first-sheet" }
      : allRun ? (qcNext ? { label: `QC entry ${qcLot.entryNo}`, why: qcWhy, go: () => openQc("lot", qcLot.entryNo), testId: "op-qc-next" }
        : again ? again
        : rejNext ? { label: `Decide rejected (entry ${rejLot.entryNo})`, why: decWhy, go: () => openRej(rejLot.entryNo), testId: "op-qc-decide-next" }
          : openJwo ? { label: `Open ${openJwo.number || "the job work draft"}`, why: "", go: () => navigate(`/admin/manufacturing/job-work/view/${idOf(openJwo)}`), testId: "op-job-work-open" }
            : { label: "Finish", why: finishWhy, go: () => { setShortReason(""); setAsk("finish"); }, testId: "op-finish" })
      // Its machine down: the work goes on at a job worker (path 2), or it resumes once maintenance releases the machine
      : run.status === "paused" && downOpen ? (jw.downtimeId ? { label: "Job work (machine down)", why: goJwWhy, go: () => goJobWork(), testId: "op-job-work-make" }
        : { label: "Resume", why: `Its machine is down (${downOpen.number}): it resumes once maintenance releases it`, go: resume, testId: "op-resume" })
      : run.status === "paused" && run.countDue ? { label: "Record output", why: recordWhy, go: openEntry, testId: "op-record" }
      : run.status === "paused" ? { label: "Resume", why: holdWhy, go: resume, testId: "op-resume", busy: true }
        : qcNext ? { label: `QC entry ${qcLot.entryNo}`, why: qcWhy, go: () => openQc("lot", qcLot.entryNo), testId: "op-qc-next" }
        : again ? again
        : rejNext ? { label: `Decide rejected (entry ${rejLot.entryNo})`, why: decWhy, go: () => openRej(rejLot.entryNo), testId: "op-qc-decide-next" }
        // Back from the job worker with some still to run: they go out next (owner's example job 2027-01-02); Finish is under Problem
        : sendMore ? { label: SEND_MORE, why: goJwWhy, go: () => goJobWork(), testId: "op-job-work-make" }
        : canFinish ? { label: "Finish", why: "", go: () => { setShortReason(""); setAsk("finish"); }, testId: "op-finish" }
        // At the job worker: what comes back, its tools and the close are all on its job work order
        : atJobWorker && open && openJwo ? { label: `Open ${openJwo.number || "the job work draft"}`, why: "", go: () => navigate(`/admin/manufacturing/job-work/view/${idOf(openJwo)}`), testId: "op-job-work-open" }
          : run.status === "running" ? { label: "Record output", why: recordWhy, go: openEntry, testId: "op-record" }
            : returnable ? { label: "Return unused", why: returnWhy, go: openBack, testId: "op-return" }
              : null;
  // What is asked now and then: under Problem
  const problems = [
    sendMore && canFinish && { label: "Finish with less", why: finishWhy, go: () => { setShortReason(""); setAsk("finish"); }, testId: "op-finish" },
    canFinish && !atJobWorker && !c.flow && run.status === "running" && { label: "Record more output", why: recordWhy, go: openEntry, testId: "op-record" },
    open && !atJobWorker && run.machineId && !c.downtime?.open && { label: "Machine down", why: downWhy, go: () => { setDown({ reason: c.reasons.downtime[0]?.code || "", fault: "" }); setAsk("down"); }, testId: "op-machine-down" },
    open && !atJobWorker && c.materials.length > 0 && { label: "Extra material", why: askWhy, go: openExtra, testId: "op-extra" },
    (!run || run.status !== "done") && c.materials.some((m) => m.source === "floor") && { label: "Floor supply", why: supplyWhy, go: floorSupply, testId: "op-floor-supply" },
    open && !atJobWorker && { label: "Handover", why: handWhy, go: openHand, testId: "op-handover" },
    // In house: job work only from its machine's open breakdown entry; at the job worker: send more of what is left
    showJw && !plannedOut && !allRun && primary?.testId !== "op-job-work-make" && { label: atJobWorker ? SEND_MORE : "Job work (machine down)", why: goJwWhy, go: () => goJobWork(), testId: "op-job-work-make" },
    returnable && primary?.testId !== "op-return" && { label: "Return unused", why: returnWhy, go: openBack, testId: "op-return" },
  ].filter(Boolean);

  return (
    <Box data-testid="shop-floor-operation">
      <Helmet><title>{`${c.wo.number} ${op.seq} ${op.label} | Parthoffset`}</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%" mt={2}>
            <FormControl><CustomFormLabel>Work Order</CustomFormLabel>
              <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf(c.wo)}`)}>{c.wo.number}</Link></FormControl>
            {/* Its state on the label's line, so the operation's name keeps the whole box */}
            <FormControl><CustomFormLabel>Operation <Tag size="sm" variant="solid" bg={floorStateColour(op.state || "")} color="white" whiteSpace="nowrap" ml={1} minH="1rem" fontSize="0.65rem" title={op.state} data-testid="op-state">{(op.state || "").split(":")[0]}</Tag></CustomFormLabel>
              <CustomInput value={`${op.seq} ${op.label}`} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Product</CustomFormLabel><CustomInput value={op.sobNumber ? `${op.sobNumber} ${op.orderProduct || ""}` : c.wo.productName || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Takes / Gives</CustomFormLabel><CustomInput value={`${n(op.inQty)} ${op.inUnit} / ${n(op.outQty)} ${op.outUnit}`} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Due</CustomFormLabel><CustomInput value={formatDate(c.wo.dueDate)} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Machine</CustomFormLabel><CustomInput value={run ? run.machineName || "By hand" : op.plannedMachine || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Shift</CustomFormLabel><CustomInput value={run ? run.shiftName || "-" : op.plannedShift || "-"} isReadOnly /></FormControl>
            <FormControl><CustomFormLabel>Operator</CustomFormLabel><CustomInput value={atJobWorker ? "At the job worker" : [run?.operatorName, run?.helpers?.length ? `with ${run.helpers.map((h) => h.name).join(", ")}` : ""].filter(Boolean).join(" ") || "At the start"} isReadOnly title={run?.helpers?.length ? `Helpers: ${run.helpers.map((h) => h.name).join(", ")}` : undefined} /></FormControl>
            <FormControl><CustomFormLabel>{showSheets ? `Good / Sorting / Reusable waste + Final scrap / Waste (${op.outUnit})` : `Good / Waste (${op.outUnit})`}</CustomFormLabel><CustomInput value={!run ? "-" : showSheets ? `${n(run.good)} / ${n(run.sorting)} / ${n(run.scrap)} / ${n(run.waste)}` : `${n(run.good)} / ${n(run.waste)}`} isReadOnly data-testid="op-figures" /></FormControl>
            <FormControl><CustomFormLabel>{`Input used / still ready (${op.inUnit})`}</CustomFormLabel><CustomInput value={`${n(c.inputUsed)} / ${n(c.inputLeft)}`} isReadOnly data-testid="op-input" /></FormControl>
            <ExpectedField forecast={c.forecast} gridColumn={{ lg: "span 2" }} />
            {c.hold && <FormControl gridColumn={{ lg: "span 3" }}><CustomFormLabel>On hold</CustomFormLabel><CustomInput value={holdWords(c.hold, c.hold.inHouse)} title={holdWords(c.hold, c.hold.inHouse)} isReadOnly color="red.600" data-testid="op-hold" /></FormControl>}
            {run?.wayReason && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Why another machine</CustomFormLabel><CustomInput value={run.wayReason} isReadOnly /></FormControl>}
            {run?.shortReasonLabel && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>Input not used</CustomFormLabel><CustomInput value={`${run.shortReasonLabel}${run.shortNote ? `: ${run.shortNote}` : ""}`} isReadOnly /></FormControl>}
          </SimpleGrid>
        </SectionLayout>
        <OperationDetails job={c.job} />
        {!plannedOut && !atJobWorker && <OperatorPhone woId={woId} seq={seq} c={c} may={may} onChange={(next) => (next ? setC(next) : load())} />}

        <SheetFlow c={c} woId={woId} seq={seq} asked={ask} onAsk={setAsk} onChange={setC} />

        {op.after.length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Comes after</Text>
            <HStack spacing={3} flexWrap="wrap">
              {op.after.map((b) => {
                const f = (c.beforeForward || []).find((x) => x.seq === b.seq);
                return <Link key={b.seq} fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/shop-floor/${woId}/${b.seq}`)}>{`${b.seq} ${b.label}: ${b.state}${f?.underQc ? `, ${n(f.forward)} accepted by QC` : ""}`}</Link>;
              })}
            </HStack>
          </>
        )}

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Material</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="op-materials" style={{ width: "100%" }}>
            <Thead><Tr><Th {...th}>Item</Th><Th {...th}>From</Th><Th {...th}>Planned</Th>{anyExtra && <Th {...th}>Extra approved</Th>}<Th {...th}>Used</Th><Th {...th}>Left to use</Th><Th {...th}>There now</Th></Tr></Thead>
            <Tbody>
              {/* Its input from the operations before it (owner 2026-12-25): what each gave on is this one's material */}
              {(c.inputs || []).map((x) => (
                <Tr key={`before-${x.seq}`} data-testid={`op-input-from-${x.seq}`}>
                  <Td {...td}>{`${x.uom.charAt(0).toUpperCase()}${x.uom.slice(1)} from ${x.seq} ${x.label}`}</Td>
                  <Td {...td}>{`${x.seq} ${x.label}: ${n(x.gave)} ${x.uom} ${x.underQc ? "accepted by QC" : "good"}`}</Td>
                  <Td {...td}>{n(x.planned)} {x.uom}</Td>{anyExtra && <Td {...td}>-</Td>}<Td {...td}>{n(x.used)} {x.uom}</Td><Td {...td}>{n(x.left)} {x.uom}</Td><Td {...td}>{n(x.there)} {x.uom}</Td>
                </Tr>
              ))}
              {c.materials.map((m) => (
                <Tr key={m.mrLineId}>
                  <Td {...td}>{m.itemName}</Td><Td {...td}>{m.place || "-"}</Td>
                  <Td {...td}>{n(m.planned)} {m.uom}</Td>{anyExtra && <Td {...td}>{m.extra > 0 ? `${n(m.extra)} ${m.uom}` : "-"}</Td>}<Td {...td}>{n(m.used)} {m.uom}</Td><Td {...td}>{n(m.left)} {m.uom}</Td>
                  <Td {...td} color={(m.source === "floor" && m.there < m.left) || m.disputed > 0 ? "red.600" : undefined}>{n(m.there)} {m.uom}{m.disputed > 0 ? ` (${n(m.disputed)} disputed)` : ""}</Td>
                </Tr>
              ))}
              {!c.materials.length && !(c.inputs || []).length && <Tr><Td {...td} colSpan={anyExtra ? 7 : 6} color="gray.500">It uses no material of the MR</Td></Tr>}
            </Tbody>
          </Table>
        </Box>

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Tools</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="op-tools" style={{ width: "100%" }}>
            <Thead><Tr><Th {...th}>Tool</Th><Th {...th}>Code</Th><Th {...th}>Revision</Th><Th {...th}>Tooling request</Th><Th {...th}>Condition</Th><Th {...th}>Where it is now</Th><Th {...th}>Since</Th><Th {...th}>Uses so far</Th><Th {...th}>Last move</Th></Tr></Thead>
            <Tbody>
              {(c.tools || []).map((t, i) => (
                <Tr key={t.toolId || `${t.kind}-${i}`}>
                  <Td {...td}>{t.name || t.label}</Td>
                  <Td {...td}>{t.toolCode || "-"}</Td>
                  <Td {...td}>{t.revision || "-"}</Td>
                  <Td {...td}>{t.stepId ? <Link color="blue.500" onClick={() => navigate(`/admin/${STEP_PAGES[t.kind]}/update/${t.stepId}`)}>{t.stepNumber}</Link> : <Link color="blue.500" onClick={() => navigate("/admin/work-order/tooling-requests")}>Not requested</Link>}</Td>
                  <Td {...td}><Tag size="sm" variant="solid" bg={t.ready ? "#50CD89" : t.condition === "damaged" ? "#D9534F" : "#7E8299"} color="white" whiteSpace="nowrap">{t.conditionLabel || t.says}</Tag></Td>
                  <Td {...td}>{t.outOrder ? <Link color="blue.500" onClick={() => navigate(`/admin/manufacturing/job-work/view/${idOf(t.outOrder)}`)}>{t.where}</Link> : t.where}</Td>
                  <Td {...td}>{t.since ? when(t.since) : "-"}</Td>
                  <Td {...td}>{t.uses === null || t.uses === undefined ? "-" : n(t.uses)}</Td>
                  <Td {...td}>{t.lastMove ? `${t.lastMove.label}, ${when(t.lastMove.at)}${t.lastMove.by ? `, ${t.lastMove.by}` : ""}${t.lastMove.note ? `: ${t.lastMove.note}` : ""}` : "-"}</Td>
                </Tr>
              ))}
              {!(c.tools || []).length && <Tr><Td {...td} colSpan={9} color="gray.500">This operation uses no tool</Td></Tr>}
            </Tbody>
          </Table>
        </Box>

        <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Output entries</Text>
        <Box overflowX="auto">
          <Table size="sm" data-testid="op-entries" style={{ width: "100%" }}>
            <Thead><Tr><Th {...th}>No</Th><Th {...th}>When</Th>{perOrder && <Th {...th}>Sales order</Th>}<Th {...th}>Good</Th>{anySheets && <Th {...th}>Sorting</Th>}{anySheets && <Th {...th}>Reusable waste</Th>}{anySheets && <Th {...th}>Final scrap</Th>}<Th {...th}>Waste</Th><Th {...th}>Why waste</Th><Th {...th}>Input</Th><Th {...th}>Operator</Th><Th {...th}>Shift</Th><Th {...th}>Material used</Th>{lotsQc && <Th {...th}>QC</Th>}<Th {...th}>Note</Th><Th {...th}></Th></Tr></Thead>
            <Tbody>
              {c.entries.map((e) => (
                <Tr key={e.entryNo} color={e.cancelledAt ? "gray.400" : undefined} data-entry={e.entryNo}>
                  <Td {...td}>{e.entryNo}</Td><Td {...td}>{when(e.createdAt)}</Td>
                  {perOrder && <Td {...td}>{e.sobNumber || "-"}</Td>}
                  <Td {...td}>{n(e.good)}</Td>{anySheets && <Td {...td}>{n(e.sorting)}</Td>}{anySheets && <Td {...td}>{n((e.scrap || 0) - (e.scrapFinal || 0))}{e.reusableReason ? ` (${e.reusableReason})` : ""}</Td>}{anySheets && <Td {...td}>{n(e.scrapFinal || 0)}{e.scrapReason ? ` (${e.scrapReason})` : ""}</Td>}<Td {...td}>{n(e.waste)}</Td><Td {...td}>{e.wasteReason || "-"}</Td>
                  <Td {...td}>{n(e.input)} {op.inUnit}</Td><Td {...td}>{e.operatorName || (e.jobWorkNumber ? `Job worker (${e.jobWorkNumber})` : "-")}</Td><Td {...td}>{e.shiftName || "-"}</Td>
                  <Td {...td}>{e.materials.map((m) => `${m.itemName} ${n(m.quantity)} ${m.uom}`).join(", ") || "-"}</Td>
                  {lotsQc && <Td {...td} data-testid={`op-qc-word-${e.entryNo}`}>{e.cancelledAt ? "-" : lotOf(e.entryNo)?.word || "-"}</Td>}
                  <Td {...td}>{e.cancelledAt ? `Cancelled: ${e.cancelReason}` : e.note || "-"}</Td>
                  <Td {...td}>
                    <HStack spacing={1}>
                      {!e.cancelledAt && lotsQc && lotOf(e.entryNo) && lotWaits(lotOf(e.entryNo)) && (
                        <Tooltip label={qcWhy} isDisabled={!qcWhy} shouldWrapChildren hasArrow>
                          <CustomButton onClick={() => openQc("lot", e.entryNo)} isDisabled={!!qcWhy} style={btn} data-testid={`op-qc-lot-${e.entryNo}`}>Inspect</CustomButton>
                        </Tooltip>
                      )}
                      {!e.cancelledAt && lotsQc && !(lotOf(e.entryNo)?.pending > 0) && (lotOf(e.entryNo)?.held > 0 || lotOf(e.entryNo)?.rework > 0) && (
                        <Tooltip label={qcWhy} isDisabled={!qcWhy} shouldWrapChildren hasArrow>
                          <CustomButton onClick={() => openQc("recheck", e.entryNo)} isDisabled={!!qcWhy} style={btn} data-testid={`op-qc-recheck-${e.entryNo}`}>Check again</CustomButton>
                        </Tooltip>
                      )}
                      {!e.cancelledAt && lotsQc && lotOf(e.entryNo)?.rejected > 0 && (
                        <Tooltip label={decWhy} isDisabled={!decWhy} shouldWrapChildren hasArrow>
                          <CustomButton onClick={() => openRej(e.entryNo)} isDisabled={!!decWhy} style={btn} data-testid={`op-qc-decide-${e.entryNo}`}>Decide rejected</CustomButton>
                        </Tooltip>
                      )}
                      {!e.cancelledAt && run && (run.status !== "done" || c.flow) && !["completed", "closed", "cancelled"].includes(c.wo.status) && may && <CustomButton designType={3} onClick={() => setCancelNo(e.entryNo)} style={btn} data-testid={`op-cancel-entry-${e.entryNo}`}>Cancel</CustomButton>}
                    </HStack>
                  </Td>
                </Tr>
              ))}
              {!c.entries.length && <Tr><Td {...td} colSpan={15} color="gray.500">Nothing recorded yet</Td></Tr>}
            </Tbody>
          </Table>
        </Box>

        {asksQc && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>In-process QC</Text>
            <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 5 }} spacing={5} w="100%">
              <FormControl><CustomFormLabel>Template</CustomFormLabel><CustomInput value={q.template ? `${q.template.name} v${q.template.version}` : "None set"} isReadOnly /></FormControl>
              <FormControl><CustomFormLabel>Checks</CustomFormLabel><CustomInput value={[q.firstSheetNeeded && "First sheet", q.lotsNeeded ? "Each lot" : lotsQc && "Each lot back from the job worker"].filter(Boolean).join(", ")} isReadOnly /></FormControl>
              {q.firstSheetNeeded && <FormControl><CustomFormLabel>First sheet</CustomFormLabel><CustomInput value={{ waiting: "Waits for QC", approved: "Approved", rejected: "Failed: a new sheet waits", not_needed: "-" }[q.firstSheet] || "-"} isReadOnly data-testid="op-qc-first" /></FormControl>}
              {lotsQc && <FormControl gridColumn={{ lg: "span 2" }}><CustomFormLabel>{`Accepted / held / rework / rejected / scrapped / waiting (${op.outUnit})`}</CustomFormLabel>
                <CustomInput value={`${n(q.totals.accepted)} / ${n(q.totals.held)} / ${n(q.totals.rework)} / ${n(q.totals.rejected)} / ${n(q.totals.scrapped)} / ${n(q.totals.pending)}`} isReadOnly data-testid="op-qc-totals" /></FormControl>}
            </SimpleGrid>
            {(q.records || []).length > 0 && (
              <Box overflowX="auto" mt={2}>
                <Table size="sm" data-testid="op-qc-records" style={{ width: "100%" }}>
                  <Thead><Tr><Th {...th}>When</Th><Th {...th}>What</Th><Th {...th}>Result</Th><Th {...th}>Accepted</Th><Th {...th}>Held</Th><Th {...th}>Rework</Th><Th {...th}>Rejected</Th><Th {...th}>Check points</Th><Th {...th}>Inspector</Th><Th {...th}>Template</Th><Th {...th}>Note</Th></Tr></Thead>
                  <Tbody>
                    {q.records.map((r) => (
                      <Tr key={idOf(r)} color={r.cancelledAt ? "gray.400" : undefined}>
                        <Td {...td}>{when(r.createdAt)}</Td>
                        <Td {...td}>{r.kind === "first_sheet" ? "First sheet" : r.kind === "lot" ? `Entry ${r.entryNo}` : `Entry ${r.entryNo}: ${r.fromBucket} again`}</Td>
                        <Td {...td} color={r.result === "approved" ? "green.600" : "red.600"}>{r.cancelledAt ? "Cancelled with its entry" : r.result === "approved" ? "Approved" : "Rejected"}</Td>
                        <Td {...td}>{r.kind === "first_sheet" ? "-" : n(r.accepted)}</Td><Td {...td}>{r.kind === "first_sheet" ? "-" : `${n(r.held)}${r.holdReason ? ` (${r.holdReason})` : ""}`}</Td>
                        <Td {...td}>{r.kind === "first_sheet" ? "-" : n(r.rework)}</Td><Td {...td}>{r.kind === "first_sheet" ? "-" : `${n(r.rejected)}${r.sorting ? ` (sorting ${n(r.sortingRejected)} of ${n(r.sorting)})` : ""}`}</Td>
                        <Td {...td}>{(r.points || []).map(markWords).join(", ")}{(r.photos || []).map((f, i) => <Link key={f} ml={2} color="blue.500" onClick={async () => { const url = await fetchStoredFile(f).catch(() => null); if (url) window.open(url, "_blank"); }} data-testid="qc-record-photo">{`Photo ${i + 1}`}</Link>)}</Td>
                        <Td {...td}>{r.inspectorName}</Td><Td {...td}>{`${r.templateName} v${r.templateVersion}`}</Td><Td {...td}>{r.note || "-"}</Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              </Box>
            )}
            {(q.decisions || []).length > 0 && (
              <>
                <Text fontSize="sm" fontWeight="bold" mt={3} mb={1}>Rejected: decided</Text>
                <Box overflowX="auto">
                  <Table size="sm" data-testid="op-qc-decisions" style={{ width: "100%" }}>
                    <Thead><Tr><Th {...th}>When</Th><Th {...th}>Entry</Th><Th {...th}>Rejected</Th><Th {...th}>Sorted good</Th><Th {...th}>Used as is</Th><Th {...th}>Rework</Th><Th {...th}>Scrap</Th><Th {...th}>Of it final scrap</Th><Th {...th}>Cause</Th><Th {...th}>Scrap settled</Th><Th {...th}>By</Th><Th {...th}>Note</Th><Th {...th}></Th></Tr></Thead>
                    <Tbody>
                      {q.decisions.map((d) => (
                        <Tr key={idOf(d)} color={d.cancelledAt ? "gray.400" : undefined}>
                          <Td {...td}>{when(d.createdAt)}</Td><Td {...td}>{d.entryNo}</Td><Td {...td}>{n(d.quantity)}</Td><Td {...td}>{n(d.sorted)}</Td>
                          <Td {...td}>{d.useAsIs ? `${n(d.useAsIs)} (${d.concession}${d.customerBy ? `; ${d.customerBy} agreed ${formatDate(d.customerOn)}` : ""})` : "-"}</Td><Td {...td}>{n(d.rework)}</Td><Td {...td}>{n(d.scrap)}</Td><Td {...td}>{n(d.scrapFinal || 0)}</Td><Td {...td}>{d.cause}</Td>
                          <Td {...td}>{d.cancelledAt ? `Cancelled: ${d.cancelReason}` : !d.scrap ? "-" : d.shortage === "make_up"
                            ? <Link color="blue.500" onClick={() => navigate(`/admin/work-order/view/${idOf({ id: d.makeUpWoId })}`)}>{`Made up: ${d.makeUpNumber}`}</Link>
                            : d.shortage === "close_short" ? `Closed short: ${d.shortReason}${d.shortNote ? `, ${d.shortNote}` : ""}` : "Not yet (Work Order: Make up or Close short)"}</Td>
                          <Td {...td}>{d.byName || "-"}</Td><Td {...td}>{d.note || "-"}</Td>
                          <Td {...td}><HStack spacing={1}>
                            {!d.cancelledAt && mayQc && <CustomButton designType={3} onClick={() => navigate(`/admin/manufacturing/capa?new=1&decision=${idOf(d)}&wo=${encodeURIComponent(c.wo?.number || "")}&seq=${op.seq}&problem=${encodeURIComponent(`${op.label}, entry ${d.entryNo}: ${d.quantity} rejected (${[d.scrap && `${d.scrap} scrap`, d.rework && `${d.rework} rework`, d.useAsIs && `${d.useAsIs} used as is`].filter(Boolean).join(", ") || "sorted good"}); cause ${d.cause}`)}`)} style={btn} data-testid={`op-qc-decision-capa-${d.entryNo}`}>CAPA</CustomButton>}
                            {!d.cancelledAt && !d.shortage && mayQc && <CustomButton designType={3} onClick={() => setUndoDec(d)} style={btn} data-testid={`op-qc-decision-cancel-${d.entryNo}`}>Cancel</CustomButton>}
                          </HStack></Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                </Box>
              </>
            )}
          </>
        )}

        {(jw.orders?.length > 0 || jw.outside > 0) && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Job work</Text>
            <HStack spacing={3} flexWrap="wrap" data-testid="op-job-work">
              <Text fontSize="0.8rem">{`${n(jw.outside)} ${op.inUnit} at job workers, ${n(jw.stillToRun)} still to run`}</Text>
              {(jw.orders || []).map((o) => (
                <HStack key={idOf(o)} spacing={1}>
                  <Link fontSize="0.8rem" color="blue.500" onClick={() => navigate(`/admin/manufacturing/job-work/view/${idOf(o)}`)}>{o.number || "Draft"}</Link>
                  <Tag size="sm" variant="solid" bg={jwoColour(o.status)} color="white">{o.status === "sent" ? "At the job worker" : "Draft"}</Tag>
                </HStack>
              ))}
            </HStack>
          </>
        )}
        {c.downtime?.open && (
          <HStack mt={4} spacing={2}>
            <Text fontSize="sm" fontWeight="bold">Machine down</Text>
            <Link fontSize="0.8rem" color="red.600" onClick={() => navigate(`/admin/manufacturing/downtime/view/${idOf(c.downtime.open)}`)} data-testid="op-downtime">{`${c.downtime.open.number}: ${c.downtime.open.status.replace(/_/g, " ")}`}</Link>
          </HStack>
        )}

        {mt.extras.length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Extra material</Text>
            <Box overflowX="auto">
              <Table size="sm" data-testid="op-extras" style={{ width: "100%" }}>
                <Thead><Tr><Th {...th}>Asked</Th><Th {...th}>Item</Th><Th {...th}>Quantity</Th><Th {...th}>Why</Th><Th {...th}>Entry</Th><Th {...th}>Asked by</Th><Th {...th}>Status</Th><Th {...th}>Decided by</Th><Th {...th}>Note</Th><Th {...th}>Issue slip</Th><Th {...th}></Th></Tr></Thead>
                <Tbody>
                  {mt.extras.map((x) => (
                    <Tr key={idOf(x)}>
                      <Td {...td}>{when(x.askedAt)}</Td><Td {...td}>{x.itemName}</Td>
                      <Td {...td}>{x.status === "approved" && x.approvedQty !== x.quantity ? `${n(x.approvedQty)} of ${n(x.quantity)}` : n(x.quantity)} {x.uom}</Td>
                      <Td {...td}>{x.reason}</Td><Td {...td}>{x.entryNo || "-"}</Td><Td {...td}>{x.askedBy || "-"}</Td>
                      <Td {...td} color={x.status === "approved" ? "green.600" : x.status === "rejected" ? "red.600" : undefined}>{{ asked: "Waits for approval", approved: "Approved", rejected: "Rejected" }[x.status]}</Td>
                      <Td {...td}>{x.decidedBy || "-"}</Td><Td {...td}>{x.decisionNote || "-"}</Td>
                      <Td {...td}>{x.issue ? <Link color="blue.500" onClick={() => navigate(`/admin/manufacturing/material-issue/${idOf(x.issue)}`)}>{`${x.issue.number || "Draft"} (${x.issue.status.replace(/_/g, " ")})`}</Link> : "-"}</Td>
                      <Td {...td}>
                        {x.status === "asked" && (
                          <HStack spacing={1}>
                            <Tooltip label={noExtraRight} isDisabled={!noExtraRight} shouldWrapChildren hasArrow>
                              <CustomButton onClick={() => setDecide({ id: idOf(x), kind: "approve", quantity: String(x.quantity), max: x.quantity, uom: x.uom, itemName: x.itemName })} isDisabled={!!noExtraRight} style={btn} data-testid="op-extra-approve">Approve</CustomButton>
                            </Tooltip>
                            <Tooltip label={noExtraRight} isDisabled={!noExtraRight} shouldWrapChildren hasArrow>
                              <CustomButton designType={3} onClick={() => setDecide({ id: idOf(x), kind: "reject", itemName: x.itemName })} isDisabled={!!noExtraRight} style={btn} data-testid="op-extra-reject">Reject</CustomButton>
                            </Tooltip>
                          </HStack>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </>
        )}

        {mt.handovers.length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Shift handovers</Text>
            <Box overflowX="auto">
              <Table size="sm" data-testid="op-handovers" style={{ width: "100%" }}>
                <Thead><Tr><Th {...th}>When</Th><Th {...th}>From</Th><Th {...th}>To</Th><Th {...th}>Meter</Th><Th {...th}>Counted / in the system</Th><Th {...th}>Status</Th><Th {...th}>Settled</Th><Th {...th}></Th></Tr></Thead>
                <Tbody>
                  {mt.handovers.map((h) => (
                    <Tr key={idOf(h)}>
                      <Td {...td}>{when(h.at)}</Td><Td {...td}>{`${h.from || "-"}${h.fromShift ? ` (${h.fromShift})` : ""}`}</Td><Td {...td}>{`${h.to}${h.toShift ? ` (${h.toShift})` : ""}`}</Td>
                      <Td {...td}>{h.meterReading || "-"}</Td>
                      <Td {...td}>{h.counts.map((x) => `${x.itemName} ${n(x.counted)} / ${n(x.system)} ${x.uom}`).join(", ") || "-"}</Td>
                      <Td {...td} color={h.status === "open" ? "red.600" : undefined}>{{ matched: "Counts match", open: "Difference open", resolved: "Resolved" }[h.status]}</Td>
                      <Td {...td}>{h.resolution ? `${h.resolution === "lost" ? "Lost" : "Found"} (${h.resolvedBy || ""}): ${h.resolveNote}` : "-"}</Td>
                      <Td {...td}>
                        {h.status === "open" && (
                          <Tooltip label={noExtraRight} isDisabled={!noExtraRight} shouldWrapChildren hasArrow>
                            <CustomButton onClick={() => setSettle({ id: idOf(h), resolution: "found" })} isDisabled={!!noExtraRight} style={btn} data-testid="op-handover-resolve">Resolve</CustomButton>
                          </Tooltip>
                        )}
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </>
        )}

        {c.pauses.length > 0 && (
          <>
            <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Pauses</Text>
            <Box overflowX="auto">
              <Table size="sm" data-testid="op-pauses" style={{ width: "100%" }}>
                <Thead><Tr><Th {...th}>Why</Th><Th {...th}>Note</Th><Th {...th}>From</Th><Th {...th}>To</Th></Tr></Thead>
                <Tbody>
                  {c.pauses.map((p) => (
                    <Tr key={idOf(p)}><Td {...td}>{p.reasonLabel}</Td><Td {...td}>{p.note || "-"}</Td><Td {...td}>{when(p.pausedAt)}</Td><Td {...td}>{p.resumedAt ? when(p.resumedAt) : "Still paused"}</Td></Tr>
                  ))}
                </Tbody>
              </Table>
            </Box>
          </>
        )}
      </FormLayout>

      {/* Owner 2026-12-25 ("is this much button we need?"): one button for the next step (Start > First sheet QC >
          Record output > Finish; Resume while paused; Return unused once done), Pause, and the rest under Problem, each
          listed only when it applies and greyed with why when it can't be used now */}
      <ButtonsLayout>
        {primary && (
          <Tooltip label={<Box whiteSpace="pre-line">{primary.why}</Box>} isDisabled={!primary.why} shouldWrapChildren hasArrow>
            <CustomButton onClick={primary.go} isLoading={primary.busy && busy} isDisabled={!!primary.why} style={btn} data-testid={primary.testId}>{primary.label}</CustomButton>
          </Tooltip>
        )}
        {run?.status === "running" && !atJobWorker && !withQc && !["count", "counted"].includes(c.flow?.phase) && <CustomButton designType={3} onClick={() => { setPauseReason(""); setAsk("pause"); }} isDisabled={!may} style={btn} data-testid="op-pause">Pause</CustomButton>}
        {/* Shown when something under it can be used now */}
        {problems.some((x) => !x.why) && (
          <Menu placement="top-start">
            <MenuButton as={Button} size="xs" variant="outline" rightIcon={<ChevronDownIcon />} style={btn} data-testid="op-problem">Problem</MenuButton>
            <MenuList fontSize="0.8rem" zIndex={20}>
              {problems.map((x) => (
                <Tooltip key={x.testId} label={x.why} isDisabled={!x.why} placement="right" hasArrow>
                  <Box><MenuItem onClick={x.go} isDisabled={!!x.why} data-testid={x.testId}>{x.label}</MenuItem></Box>
                </Tooltip>
              ))}
            </MenuList>
          </Menu>
        )}
        <CustomButton designType={3} onClick={() => navigate(`/admin/manufacturing/shop-floor/${woId}`)} style={btn} data-testid="op-board">Back to the board</CustomButton>
      </ButtonsLayout>

      {/* Start: machine, operator, shift; another machine than planned says why */}
      <ReasonDialog
        isOpen={ask === "start"}
        title={`Start ${op.seq} ${op.label}?`}
        prompt={primary?.label === "Start Make Ready" ? "Its Make Ready starts, with its time; its tools go out to it now." : primary?.label === "Start Production" ? "Production starts, with its time." : firstAtStart ? "Run the first sheet and check it: it starts once the first sheet passes, and its start time is then. Its tools go out to it now." : "Its tools go out to it now."}
        placeholder={differs ? "Why another machine (e.g. the planned press is down)" : "Note (optional)"}
        confirmLabel={firstAtStart ? "First sheet passed: Start" : "Start"}
        colorScheme="blue"
        minLength={0}
        validate={startWhyNow}
        onClose={() => setAsk(null)}
        onConfirm={(reason) => post("start", {
          machineId: start.machineId || null, operatorId: start.operatorId, helperIds: (start.helperIds || []).filter((h) => h !== start.operatorId), shiftId: start.shiftId || null, wayReason: reason || null,
          ...(firstAtStart ? { firstSheet: { inspectorId: start.inspectorId, points: Object.entries(start.points || {}).map(([parameter, value]) => ({ parameter, value })) } } : {}),
        })}
      >
        <SimpleGrid columns={3} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Machine</CustomFormLabel>
            <Select {...select} value={start.machineId} onChange={(e) => setStart((x) => ({ ...x, machineId: e.target.value }))} aria-label="Machine">
              {!c.start.machines.length && <option value="">By hand</option>}
              {c.start.machines.map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}{idOf(m) === planned ? " (planned)" : ""}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Operator</CustomFormLabel>
            <Select {...select} value={start.operatorId} onChange={(e) => setStart((x) => ({ ...x, operatorId: e.target.value }))} aria-label="Operator">
              <option value="">Choose</option>
              {people.map((p) => <option key={idOf(p)} value={idOf(p)} disabled={!!p.why} title={p.why || ""}>{p.why ? `${p.name} (not authorised)` : p.name}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Shift</CustomFormLabel>
            <Select {...select} value={start.shiftId} onChange={(e) => setStart((x) => ({ ...x, shiftId: e.target.value }))} aria-label="Shift">
              <option value="">None</option>
              {c.start.shifts.map((s) => <option key={idOf(s)} value={idOf(s)}>{s.name}</option>)}
            </Select></FormControl>
        </SimpleGrid>
        <FormControl mb={2}><CustomFormLabel>Helpers</CustomFormLabel>
          <Menu closeOnSelect={false} matchWidth>
            <MenuButton as={Button} size="sm" variant="outline" w="100%" textAlign="left" fontWeight="normal" fontSize="0.8rem" rightIcon={<ChevronDownIcon />} data-testid="start-helpers">
              {(start.helperIds || []).length ? people.filter((p) => start.helperIds.includes(idOf(p)) && idOf(p) !== start.operatorId).map((p) => p.name).join(", ") || "None" : "None"}
            </MenuButton>
            <MenuList maxH="14rem" overflowY="auto" fontSize="0.8rem">
              <MenuOptionGroup type="checkbox" value={start.helperIds || []} onChange={(v) => setStart((x) => ({ ...x, helperIds: [].concat(v) }))}>
                {people.filter((p) => idOf(p) !== start.operatorId).map((p) => <MenuItemOption key={idOf(p)} value={idOf(p)}>{p.name}</MenuItemOption>)}
              </MenuOptionGroup>
            </MenuList>
          </Menu></FormControl>
        {firstAtStart && ask === "start" && (
          <Box mb={2} data-testid="start-first-sheet">
            <Text fontSize="sm" fontWeight="bold" mb={1}>{`First sheet QC${c.qc?.template ? `: ${c.qc.template.name} v${c.qc.template.version}` : ""}`}</Text>
            <FormControl mb={2}><CustomFormLabel>Checked by</CustomFormLabel>
              <Select {...select} value={start.inspectorId} onChange={(e) => setStart((x) => ({ ...x, inspectorId: e.target.value }))} aria-label="Inspector" data-testid="start-inspector">
                <option value="">Choose</option>
                {(c.qc?.inspectors || []).map((p) => <option key={idOf(p)} value={idOf(p)} disabled={idOf(p) === start.operatorId} title={idOf(p) === start.operatorId ? "Runs it: another person checks it" : ""}>{idOf(p) === start.operatorId ? `${p.name} (runs it)` : p.name}</option>)}
              </Select></FormControl>
            <Table size="sm">
              <Thead><Tr><Th {...th}>Check point</Th><Th {...th}>Asks</Th><Th {...th}>Found</Th></Tr></Thead>
              <Tbody>
                {startPoints.map((p) => (
                  <Tr key={p.parameter}>
                    <Td {...td}>{p.parameter}</Td>
                    <Td {...td}>{asksOf(p)}</Td>
                    <Td {...td}>
                      {p.numeric
                        ? <CustomInput type={manySamples(p) ? "text" : "number"} step="any" placeholder={manySamples(p) ? `${p.samples} readings, commas between` : undefined} value={start.points?.[p.parameter] ?? ""} onChange={(e) => setStart((x) => ({ ...x, points: { ...x.points, [p.parameter]: e.target.value } }))} aria-label={p.parameter} />
                        : <Select {...select} value={start.points?.[p.parameter] ?? "Pass"} onChange={(e) => setStart((x) => ({ ...x, points: { ...x.points, [p.parameter]: e.target.value } }))} aria-label={p.parameter}><option value="Pass">Pass</option><option value="Fail">Fail</option></Select>}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        )}
      </ReasonDialog>

      {/* An output entry: good and waste; the material it used, the plan's share by default */}
      <ReasonDialog
        isOpen={ask === "entry"}
        title={`Record output: ${op.seq} ${op.label}`}
        prompt={`${n(c.inputLeft)} ${op.inUnit} ready for it.`}
        placeholder="Note (optional)"
        confirmLabel="Record"
        colorScheme="blue"
        minLength={0}
        validate={() => (!(used > 0) ? `How many ${op.inUnit} were run?` : entry.good === "" ? `How many good ${op.outUnit} came out? 0 when none` : entryWaste < 0 ? `More good than the ${n(used)} ${op.inUnit} run make` : used > c.inputLeft ? `Only ${n(c.inputLeft)} ${op.inUnit} are ready for it` : "")}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post("entries", {
          scanId: entry.scanId, good: Number(entry.good) || 0, run: used, wasteReason: entry.wasteReason || null, note: note || null,
          materials: c.materials.filter((m) => entry.uses[m.mrLineId] !== undefined).map((m) => ({ mrLineId: m.mrLineId, quantity: Number(entry.uses[m.mrLineId]) || 0 })),
        })}
      >
        <SimpleGrid columns={4} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>{`Run (${op.inUnit})`}</CustomFormLabel><CustomInput type="number" min={0} value={entry.run} onChange={(e) => setEntry((x) => ({ ...x, run: e.target.value }))} aria-label="Run" data-testid="entry-run" /></FormControl>
          <FormControl><CustomFormLabel>{`Good (${op.outUnit})`}</CustomFormLabel><CustomInput type="number" min={0} value={entry.good} onChange={(e) => setEntry((x) => ({ ...x, good: e.target.value }))} aria-label="Good" data-testid="entry-good" /></FormControl>
          <FormControl><CustomFormLabel>{`Waste (${op.outUnit})`}</CustomFormLabel><CustomInput value={entryWaste >= 0 ? n(entryWaste) : "-"} isReadOnly aria-label="Waste" data-testid="entry-waste" /></FormControl>
          <FormControl><CustomFormLabel>Why waste</CustomFormLabel>
            <Select {...select} value={entry.wasteReason} onChange={(e) => setEntry((x) => ({ ...x, wasteReason: e.target.value }))} isDisabled={!(entryWaste > 0)} aria-label="Why waste">
              <option value="">Process waste</option>
              {c.reasons.waste.filter((r) => String(r.code).toUpperCase() !== "PROCESS").map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select></FormControl>
        </SimpleGrid>
        {c.materials.length > 0 && (
          <Table size="sm" mb={2}>
            <Thead><Tr><Th {...th}>{`Material used (input ${n(used)} ${op.inUnit})`}</Th><Th {...th}>Quantity</Th></Tr></Thead>
            <Tbody>
              {c.materials.map((m) => (
                <Tr key={m.mrLineId}>
                  <Td {...td}>{m.itemName} <Text as="span" color="gray.500">{`(${m.left} ${m.uom} left)`}</Text></Td>
                  <Td {...td}><CustomInput type="number" min={0} step="any" value={usedOf(m)} onChange={(e) => setEntry((x) => ({ ...x, uses: { ...x.uses, [m.mrLineId]: e.target.value } }))} aria-label={`${m.itemName} used`} /></Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </ReasonDialog>

      {/* Machine down (step 11): a breakdown entry; the operation is paused and the machine blocked until maintenance releases it */}
      <ReasonDialog
        isOpen={ask === "down"}
        title={`Machine down: ${run?.machineName || ""}`}
        prompt="This operation is paused. Nothing is placed, started or resumed on the machine until maintenance releases it; what is still to run may go to a job worker meanwhile."
        placeholder="The fault (what is broken)"
        confirmLabel="Machine down"
        minLength={0}
        validate={() => (!down.reason ? "Why is it down? Choose a reason" : "")}
        onClose={() => setAsk(null)}
        onConfirm={async (fault) => {
          await apiClient.post("/downtime", { machineId: c.downtime.machineId, reason: down.reason, fault: fault || null, woId, seq: Number(seq) });
          setAsk(null);
          load();
        }}
      >
        <FormControl mb={2}><CustomFormLabel>Why</CustomFormLabel>
          <Select {...select} value={down.reason} onChange={(e) => setDown((x) => ({ ...x, reason: e.target.value }))} aria-label="Why down">
            {c.reasons.downtime.map((r) => <option key={r.code} value={r.code}>{r.label}{r.needsNote ? " (say the fault)" : ""}</option>)}
          </Select></FormControl>
      </ReasonDialog>
      {/* Extra material (step 12): which line, how much, the entry that spoiled it; why in the reason box */}
      <ReasonDialog
        isOpen={ask === "extra"}
        title={`Extra material: ${op.seq} ${op.label}`}
        prompt="It waits for approval; approved, its MR line asks more and the store gets a draft issue slip."
        placeholder="Why more is needed (e.g. the press spoiled 1,000 sheets)"
        confirmLabel="Ask"
        colorScheme="blue"
        validate={() => (!extra.mrLineId ? "Choose the material" : !(Number(extra.quantity) > 0) ? "Give how much more" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(reason) => post("extras", { mrLineId: extra.mrLineId, quantity: Number(extra.quantity), entryNo: extra.entryNo ? Number(extra.entryNo) : null, reason })}
      >
        <SimpleGrid columns={3} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Material</CustomFormLabel>
            <Select {...select} value={extra.mrLineId} onChange={(e) => setExtra((x) => ({ ...x, mrLineId: e.target.value }))} aria-label="Material">
              {c.materials.map((m) => <option key={m.mrLineId} value={m.mrLineId}>{`${m.itemName} (${m.uom})`}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>More</CustomFormLabel><CustomInput type="number" min={0} step="any" value={extra.quantity} onChange={(e) => setExtra((x) => ({ ...x, quantity: e.target.value }))} aria-label="Extra quantity" data-testid="extra-quantity" /></FormControl>
          <FormControl><CustomFormLabel>Spoiled at entry</CustomFormLabel>
            <Select {...select} value={extra.entryNo} onChange={(e) => setExtra((x) => ({ ...x, entryNo: e.target.value }))} aria-label="Spoiled at entry">
              <option value="">None</option>
              {c.entries.filter((e) => !e.cancelledAt && e.waste > 0).map((e) => <option key={e.entryNo} value={e.entryNo}>{`Entry ${e.entryNo}: ${n(e.waste)} waste`}</option>)}
            </Select></FormControl>
        </SimpleGrid>
      </ReasonDialog>

      {/* An extra ask decided: approved (all or less), or rejected with why */}
      <ReasonDialog
        isOpen={!!decide}
        title={decide?.kind === "approve" ? `Approve extra ${decide?.itemName || ""}?` : `Reject extra ${decide?.itemName || ""}?`}
        prompt={decide?.kind === "approve" ? "Its MR line then asks and holds this much more; a store line gets its draft issue slip." : ""}
        placeholder={decide?.kind === "approve" ? "Note (optional)" : "Why it is rejected"}
        confirmLabel={decide?.kind === "approve" ? "Approve" : "Reject"}
        colorScheme={decide?.kind === "approve" ? "blue" : "red"}
        minLength={decide?.kind === "approve" ? 0 : 5}
        validate={() => (decide?.kind === "approve" && !(Number(decide.quantity) > 0) ? "Give the quantity approved" : "")}
        onClose={() => setDecide(null)}
        onConfirm={async (note) => {
          const res = await apiClient.post(`/shop-floor/${woId}/${seq}/extras/${decide.id}/${decide.kind}`, decide.kind === "approve" ? { quantity: Number(decide.quantity), note: note || null } : { note });
          setDecide(null);
          if (res?.data) setC(res.data);
        }}
      >
        {decide?.kind === "approve" && (
          <FormControl mb={2}><CustomFormLabel>{`Approved (${decide.uom}, at most ${n(decide.max)})`}</CustomFormLabel>
            <CustomInput type="number" min={0} step="any" value={decide.quantity} onChange={(e) => setDecide((x) => ({ ...x, quantity: e.target.value }))} aria-label="Approved quantity" /></FormControl>
        )}
      </ReasonDialog>

      {/* Unused store material back: to its lots in the store, or quarantine when damaged; why in the reason box */}
      <ReasonDialog
        isOpen={ask === "return"}
        title={`Return unused: ${op.seq} ${op.label}`}
        prompt="It goes back on its issue slips into the lots it came from; the MR line then holds that much less."
        placeholder="Why it goes back (e.g. the run needed less)"
        confirmLabel="Return"
        colorScheme="blue"
        validate={() => (!Object.values(back).some((b) => Number(b.quantity) > 0) ? "Give what goes back" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(reason) => post("return", { lines: Object.entries(back).filter(([, b]) => Number(b.quantity) > 0).map(([mrLineId, b]) => ({ mrLineId, quantity: Number(b.quantity), returnTo: b.to, reason })) })}
      >
        <Table size="sm" mb={2}>
          <Thead><Tr><Th {...th}>Material</Th><Th {...th}>Unused</Th><Th {...th}>Back</Th><Th {...th}>To</Th></Tr></Thead>
          <Tbody>
            {mt.unused.map((u) => (
              <Tr key={u.mrLineId}>
                <Td {...td}>{u.itemName}</Td><Td {...td}>{n(u.unused)} {u.uom}</Td>
                <Td {...td}><CustomInput type="number" min={0} step="any" value={back[u.mrLineId]?.quantity ?? ""} onChange={(e) => setBack((x) => ({ ...x, [u.mrLineId]: { ...x[u.mrLineId], quantity: e.target.value } }))} aria-label={`${u.itemName} back`} /></Td>
                <Td {...td}>
                  <Select {...select} value={back[u.mrLineId]?.to || "stock"} onChange={(e) => setBack((x) => ({ ...x, [u.mrLineId]: { ...x[u.mrLineId], to: e.target.value } }))} aria-label={`${u.itemName} to`}>
                    <option value="stock">Store (its lot)</option><option value="quarantine">Quarantine (damaged)</option>
                  </Select>
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </ReasonDialog>

      {/* Shift handover: the incoming operator and shift, the meter, the unused material counted */}
      <ReasonDialog
        isOpen={ask === "handover"}
        title={`Handover: ${op.seq} ${op.label}`}
        prompt="Counts that differ from the system open a difference; the disputed quantity is not used until it is resolved."
        placeholder="Note: faults, lots, tools (optional)"
        confirmLabel="Hand over"
        colorScheme="blue"
        minLength={0}
        validate={() => (!hand.toOperatorId ? "Who takes over?" : mt.unused.some((u) => hand.counts[u.mrLineId] === "" || hand.counts[u.mrLineId] === undefined) ? "Count each material" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post("handover", {
          toOperatorId: hand.toOperatorId, toShiftId: hand.toShiftId || null, meterReading: hand.meterReading || null, note: note || null,
          counts: mt.unused.map((u) => ({ mrLineId: u.mrLineId, counted: Number(hand.counts[u.mrLineId]) })),
        })}
      >
        <SimpleGrid columns={3} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Takes over</CustomFormLabel>
            <Select {...select} value={hand.toOperatorId} onChange={(e) => setHand((x) => ({ ...x, toOperatorId: e.target.value }))} aria-label="Takes over">
              <option value="">Choose</option>
              {people.map((p) => <option key={idOf(p)} value={idOf(p)} disabled={!!p.why} title={p.why || ""}>{p.why ? `${p.name} (not authorised)` : p.name}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Shift</CustomFormLabel>
            <Select {...select} value={hand.toShiftId} onChange={(e) => setHand((x) => ({ ...x, toShiftId: e.target.value }))} aria-label="Next shift">
              <option value="">Same</option>
              {c.start.shifts.map((s) => <option key={idOf(s)} value={idOf(s)}>{s.name}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Meter reading</CustomFormLabel><CustomInput value={hand.meterReading} maxLength={60} onChange={(e) => setHand((x) => ({ ...x, meterReading: e.target.value }))} aria-label="Meter reading" /></FormControl>
        </SimpleGrid>
        {mt.unused.length > 0 && (
          <Table size="sm" mb={2}>
            <Thead><Tr><Th {...th}>Unused material</Th><Th {...th}>Counted</Th></Tr></Thead>
            <Tbody>
              {mt.unused.map((u) => (
                <Tr key={u.mrLineId}>
                  <Td {...td}>{u.itemName} ({u.uom})</Td>
                  <Td {...td}><CustomInput type="number" min={0} step="any" value={hand.counts[u.mrLineId] ?? ""} onChange={(e) => setHand((x) => ({ ...x, counts: { ...x.counts, [u.mrLineId]: e.target.value } }))} aria-label={`${u.itemName} counted`} /></Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </ReasonDialog>

      {/* A handover difference settled: found (the system stands) or lost (the count stands, posted apart from the entries) */}
      <ReasonDialog
        isOpen={!!settle}
        title="Resolve the handover difference"
        placeholder="How it was settled (e.g. recounted twice)"
        confirmLabel="Resolve"
        colorScheme="blue"
        onClose={() => setSettle(null)}
        onConfirm={async (note) => {
          const res = await apiClient.post(`/shop-floor/${woId}/${seq}/handovers/${settle.id}/resolve`, { resolution: settle.resolution, note });
          setSettle(null);
          if (res?.data) setC(res.data);
        }}
      >
        <FormControl mb={2}><CustomFormLabel>Outcome</CustomFormLabel>
          <Select {...select} value={settle?.resolution || "found"} onChange={(e) => setSettle((x) => ({ ...x, resolution: e.target.value }))} aria-label="Outcome">
            <option value="found">Found: the system figure stands</option><option value="lost">Lost: the count stands</option>
          </Select></FormControl>
      </ReasonDialog>

      <JobWorkDialog isOpen={ask === "jobwork"} onClose={() => setAsk(null)} woId={woId} seq={seq} downtimeId={jw.downtimeId || null} />

      <ReasonDialog
        isOpen={ask === "pause"}
        title={`Pause ${op.seq} ${op.label}?`}
        prompt="Nothing is recorded on it while it is paused."
        placeholder="Note (what happened)"
        confirmLabel="Pause"
        colorScheme="orange"
        minLength={0}
        validate={() => (!pauseReason ? "Why is it paused? Choose a reason" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post("pause", { reason: pauseReason, note: note || null })}
      >
        <FormControl mb={2}><CustomFormLabel>Why</CustomFormLabel>
          <Select {...select} value={pauseReason} onChange={(e) => setPauseReason(e.target.value)} aria-label="Why paused">
            <option value="">Choose</option>
            {c.reasons.downtime.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </Select></FormControl>
      </ReasonDialog>

      <ReasonDialog
        isOpen={ask === "finish"}
        title={`Finish ${op.seq} ${op.label}?`}
        prompt={c.inputLeft > 0 ? `${n(c.inputLeft)} ${op.inUnit} ready for it are not used: say why. Its tools go back to inspection.` : "Its input is all used. Its tools go back to inspection."}
        placeholder="Note"
        confirmLabel="Finish"
        colorScheme="blue"
        minLength={0}
        validate={() => (c.inputLeft > 0 && !shortReason ? "Choose why the rest is not used" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post("finish", { reason: shortReason || null, note: note || null })}
      >
        {c.inputLeft > 0 && (
          <FormControl mb={2}><CustomFormLabel>Why not used</CustomFormLabel>
            <Select {...select} value={shortReason} onChange={(e) => setShortReason(e.target.value)} aria-label="Why not used">
              <option value="">Choose</option>
              {c.reasons.closeShort.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select></FormControl>
        )}
      </ReasonDialog>

      {/* In-process QC: every check point marked, the inspector (not the operator); a lot split into what goes on and not */}
      <ReasonDialog
        isOpen={!!qc}
        title={!qc ? "" : qc.kind === "first_sheet" ? `First sheet QC: ${op.seq} ${op.label}` : qc.kind === "lot" ? `QC of entry ${qc.entryNo}: ${op.seq} ${op.label}` : `Check again: entry ${qc.entryNo} ${qc.from}`}
        prompt={!qc ? "" : qc.kind === "first_sheet" ? c.flow ? "Any Fail: correct it and check a new sheet." : "Every point passed: output may be recorded. Any Fail: adjust the setup and send a new sheet." : `${n(qcLeft)} good${qc.sorting ? ` and ${n(qc.sorting)} sorting` : ""} ${op.outUnit} to check${qc.thenJobWork ? " first, then the job work opens" : ""}. Only accepted goes on to the next operation${q.rejectsToScrap ? `; rejected is ${op.label} scrap` : ""}.`}
        placeholder="Note (optional)"
        confirmLabel={qc?.thenJobWork ? "Save QC and go on" : "Save QC"}
        colorScheme="blue"
        minLength={0}
        validate={() => {
          if (!qc.inspectorId) return "Choose the inspector";
          const empty = (q.template?.points || []).filter((p) => pointEmpty(p, qc.points[p.parameter]));
          if (empty.length) return `Mark every check point: ${empty.map((p) => (manySamples(p) ? `${p.parameter} (${p.samples} readings)` : p.parameter)).join(", ")}`;
          if (qc.kind !== "first_sheet") {
            const sum = ["accepted", "held", "rework", "rejected"].reduce((t, k) => t + (Number(qc[k]) || 0), 0);
            if (sum !== qcLeft) return `Accepted, held, rework and rejected make ${sum}: they must make ${qcLeft}`;
            if (qcFail && Number(qc.accepted) > 0) return "A check point failed: nothing can be accepted";
            if (Number(qc.sortingRejected) > qc.sorting || Number(qc.sortingRejected) < 0) return `Only ${n(qc.sorting)} sorting are there`;
            if (qcSplits && (qcFinal < 0 || qcFinal > qcRejected || !Number.isInteger(qcFinal))) return `Final scrap: a whole number from 0 to ${n(qcRejected)} (what is rejected)`;
            if (askCause && !qc.cause) return "Whose are the rejected? Choose the cause";
            if (Number(qc.held) > 0 && qc.holdReason.trim().length < 3) return "Say why it is held";
          }
          return "";
        }}
        onClose={() => setQc(null)}
        onConfirm={async (note) => {
          const saved = await post("qc", {
            kind: qc.kind, entryNo: qc.entryNo, from: qc.from, quantity: qcLeft || undefined, inspectorId: qc.inspectorId, note: note || null,
            points: Object.entries(qc.points).map(([parameter, value]) => ({ parameter, value })),
            accepted: Number(qc.accepted) || 0, held: Number(qc.held) || 0, rework: Number(qc.rework) || 0, rejected: Number(qc.rejected) || 0, holdReason: qc.holdReason || null,
            ...(qc.sorting ? { sortingRejected: Number(qc.sortingRejected) || 0 } : {}), ...(askCause ? { cause: qc.cause } : {}),
            // The final scrap, of the rejected good first, the rest of the rejected sorting
            ...(qcSplits ? { scrapFinal: Math.min(qcFinal, Number(qc.rejected) || 0), sortingFinal: Math.max(0, qcFinal - (Number(qc.rejected) || 0)) } : {}),
            ...(qc.photos?.length ? { photos: qc.photos } : {}),
          });
          setQc(null);
          if (qc.thenJobWork) goJobWork(saved?.qc);
        }}
      >
        {qc && (
          <Box mb={2}>
            <SimpleGrid columns={qc.kind === "recheck" ? 2 : 1} spacing={2} mb={2}>
              <FormControl><CustomFormLabel>Inspector</CustomFormLabel>
                <Select {...select} value={qc.inspectorId} onChange={(e) => setQc((x) => ({ ...x, inspectorId: e.target.value }))} aria-label="Inspector">
                  <option value="">Choose</option>
                  {(q.inspectors || []).map((p) => <option key={idOf(p)} value={idOf(p)} disabled={!!p.why} title={p.why || ""}>{p.why ? `${p.name} (ran it)` : p.name}</option>)}
                </Select></FormControl>
              {qc.kind === "recheck" && (
                <FormControl><CustomFormLabel>Check again</CustomFormLabel>
                  <Select {...select} value={qc.from} aria-label="Check again" onChange={(e) => {
                    const lot = lotOf(qc.entryNo); const left = e.target.value === "held" ? lot.held : lot.rework;
                    setQc((x) => ({ ...x, from: e.target.value, accepted: String(left), held: "0", rework: "0", rejected: "0" }));
                  }}>
                    {lotOf(qc.entryNo)?.held > 0 && <option value="held">{`What was held (${lotOf(qc.entryNo).held})`}</option>}
                    {lotOf(qc.entryNo)?.rework > 0 && <option value="rework">{`What was reworked (${lotOf(qc.entryNo).rework})`}</option>}
                  </Select></FormControl>
              )}
            </SimpleGrid>
            <Table size="sm" mb={2}>
              <Thead><Tr><Th {...th}>Check point</Th><Th {...th}>Asks</Th><Th {...th}>Found</Th></Tr></Thead>
              <Tbody>
                {(q.template?.points || []).map((p) => (
                  <Tr key={p.parameter}>
                    <Td {...td}>{p.parameter}</Td>
                    <Td {...td}>{asksOf(p)}</Td>
                    <Td {...td}>
                      {p.numeric
                        ? <CustomInput type={manySamples(p) ? "text" : "number"} step="any" placeholder={manySamples(p) ? `${p.samples} readings, commas between` : undefined} color={pointFails(p, qc.points[p.parameter]) ? "red.600" : undefined} value={qc.points[p.parameter]} onChange={(e) => setQc((x) => ({ ...x, points: { ...x.points, [p.parameter]: e.target.value } }))} aria-label={p.parameter} />
                        : <Select {...select} value={qc.points[p.parameter]} onChange={(e) => setQc((x) => ({ ...x, points: { ...x.points, [p.parameter]: e.target.value } }))} aria-label={p.parameter}><option value="Pass">Pass</option><option value="Fail">Fail</option></Select>}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            <QcPhotos photos={qc.photos || []} onChange={(photos) => setQc((x) => ({ ...x, photos }))} />
            {qc.kind !== "first_sheet" && (
              <SimpleGrid columns={4} spacing={2} mb={2}>
                {[["accepted", "Accepted"], ["held", "Held"], ["rework", "Rework"], ["rejected", "Rejected"]].filter(([k]) => k !== "rework" || q.reworkAllowed).map(([k, label]) => (
                  <FormControl key={k}><CustomFormLabel>{label}</CustomFormLabel>
                    <CustomInput type="number" min={0} value={qc[k]} onChange={(e) => setQc((x) => {
                      // What is held, reworked or rejected comes off the accepted by itself
                      const y = { ...x, [k]: e.target.value };
                      return k === "accepted" ? y : { ...y, accepted: String(Math.max(0, qcLeft - (Number(y.held) || 0) - (Number(y.rework) || 0) - (Number(y.rejected) || 0))) };
                    })} aria-label={label} data-testid={`qc-${k}`} /></FormControl>
                ))}
              </SimpleGrid>
            )}
            {qc.sorting > 0 && (
              <SimpleGrid columns={2} spacing={2} mb={2}>
                <FormControl><CustomFormLabel>Sorting stays</CustomFormLabel><CustomInput value={n(qc.sorting - (Number(qc.sortingRejected) || 0))} isReadOnly aria-label="Sorting stays" data-testid="qc-sorting" /></FormControl>
                <FormControl><CustomFormLabel>Sorting rejected</CustomFormLabel><CustomInput type="number" min={0} value={qc.sortingRejected} onChange={(e) => setQc((x) => ({ ...x, sortingRejected: e.target.value }))} aria-label="Sorting rejected" data-testid="qc-sorting-rejected" /></FormControl>
              </SimpleGrid>
            )}
            {qcSplits && qcRejected > 0 && (
              <SimpleGrid columns={3} spacing={2} mb={2} p={2} bg="#FFF9E6" borderRadius="md">
                <FormControl><CustomFormLabel>{`Rejected (${op.outUnit})`}</CustomFormLabel><CustomInput value={n(qcRejected)} isReadOnly aria-label="Rejected in all" /></FormControl>
                <FormControl><CustomFormLabel>Reusable waste</CustomFormLabel><CustomInput value={n(Math.max(0, qcRejected - qcFinal))} isReadOnly aria-label="Reusable waste" data-testid="qc-reusable" /></FormControl>
                <FormControl><CustomFormLabel>Final scrap</CustomFormLabel><CustomInput type="number" min={0} value={qc.finalScrap} onChange={(e) => setQc((x) => ({ ...x, finalScrap: e.target.value }))} aria-label="Final scrap" data-testid="qc-final-scrap" /></FormControl>
              </SimpleGrid>
            )}
            {qcSplits && (() => {
              const e = c.entries.find((x) => x.entryNo === qc.entryNo);
              return <Text fontSize="0.8rem" fontWeight="bold" mb={2} data-testid="qc-after">{`Goes on: ${n(qc.accepted)} good, ${n(qc.sorting - (Number(qc.sortingRejected) || 0))} sorting. ${op.label} keeps ${n((e?.scrap || 0) - (e?.scrapFinal || 0) + Math.max(0, qcRejected - qcFinal))} reusable waste and ${n((e?.scrapFinal || 0) + qcFinal)} final scrap`}</Text>;
            })()}
            {askCause && (
              <FormControl mb={2}><CustomFormLabel>Whose are the rejected</CustomFormLabel>
                <Select {...select} value={qc.cause} onChange={(e) => setQc((x) => ({ ...x, cause: e.target.value }))} aria-label="Whose are the rejected" data-testid="qc-cause">
                  <option value="">Choose</option>
                  {(c.reasons.qcCause || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                </Select></FormControl>
            )}
            {qc.kind !== "first_sheet" && Number(qc.held) > 0 && (
              <FormControl mb={2}><CustomFormLabel>Why held</CustomFormLabel><CustomInput value={qc.holdReason} onChange={(e) => setQc((x) => ({ ...x, holdReason: e.target.value }))} aria-label="Why held" /></FormControl>
            )}
          </Box>
        )}
      </ReasonDialog>

      {/* Rejected sheets (owner 2026-12-26): QC splits them, names the cause; no settings */}
      <ReasonDialog
        isOpen={!!rej}
        title={rej ? `Rejected of entry ${rej.entryNo}: ${op.seq} ${op.label}` : ""}
        prompt={`${n(rejLeft)} ${op.outUnit} rejected wait for a decision. Sorted good and used as is go on; rework is checked again; scrap leaves the job short (made up or closed short on the Work Order).`}
        placeholder="Note (optional)"
        confirmLabel="Save decision"
        colorScheme="blue"
        minLength={0}
        validate={() => {
          if (!rej.cause) return "Whose are the rejected sheets? Choose the cause";
          const sum = ["sorted", "useAsIs", "rework", "scrap"].reduce((t, k) => t + (Number(rej[k]) || 0), 0);
          if (sum <= 0) return "Give how many are sorted good, used as is, reworked or scrapped";
          if (sum > rejLeft) return `Sorted good, use as is, rework and scrap make ${sum}: only ${rejLeft} wait for a decision`;
          if ((Number(rej.scrapFinal) || 0) > (Number(rej.scrap) || 0) || (Number(rej.scrapFinal) || 0) < 0) return `Final scrap: from 0 to ${n(Number(rej.scrap) || 0)} (the scrap)`;
          return customerOkWhy(rej.useAsIs, rej, c.useAsIsOk);
        }}
        onClose={() => setRej(null)}
        onConfirm={async (note) => {
          if (rejCause?.needsNote && !note) throw new Error(`"${rejCause.label}" needs a note: say what happened`);
          const sum = ["sorted", "useAsIs", "rework", "scrap"].reduce((t, k) => t + (Number(rej[k]) || 0), 0);
          await post("qc/decision", {
            entryNo: rej.entryNo, quantity: sum, sorted: Number(rej.sorted) || 0, useAsIs: Number(rej.useAsIs) || 0, rework: Number(rej.rework) || 0, scrap: Number(rej.scrap) || 0,
            ...(c.flow?.count.scrap ? { scrapFinal: Number(rej.scrapFinal) || 0 } : {}),
            cause: rej.cause, concession: rej.concession || null, customerBy: rej.customerBy || null, customerOn: rej.customerOn || null, note: note || null,
          });
          setRej(null);
        }}
      >
        {rej && (
          <Box mb={2}>
            <SimpleGrid columns={4} spacing={2} mb={2}>
              {[["sorted", "Sorted good"], ["useAsIs", "Use as is"], ["rework", "Rework"], ["scrap", "Scrap"]].filter(([k]) => k !== "rework" || q.reworkAllowed).map(([k, label]) => (
                <FormControl key={k}><CustomFormLabel>{label}</CustomFormLabel>
                  <CustomInput type="number" min={0} value={rej[k]} onChange={(e) => setRej((x) => ({ ...x, [k]: e.target.value }))} aria-label={label} data-testid={`rej-${k}`} /></FormControl>
              ))}
            </SimpleGrid>
            {c.flow?.count.scrap && Number(rej.scrap) > 0 && (
              <SimpleGrid columns={2} spacing={2} mb={2} p={2} bg="#FFF9E6" borderRadius="md">
                <FormControl><CustomFormLabel>Of the scrap: reusable waste</CustomFormLabel><CustomInput value={n(Math.max(0, (Number(rej.scrap) || 0) - (Number(rej.scrapFinal) || 0)))} isReadOnly aria-label="Reusable waste" data-testid="rej-reusable" /></FormControl>
                <FormControl><CustomFormLabel>Of the scrap: final scrap</CustomFormLabel><CustomInput type="number" min={0} value={rej.scrapFinal} onChange={(e) => setRej((x) => ({ ...x, scrapFinal: e.target.value }))} aria-label="Final scrap" data-testid="rej-final-scrap" /></FormControl>
              </SimpleGrid>
            )}
            <FormControl mb={2}><CustomFormLabel>Cause</CustomFormLabel>
              <Select {...select} value={rej.cause} onChange={(e) => setRej((x) => ({ ...x, cause: e.target.value }))} aria-label="Cause" data-testid="rej-cause">
                <option value="">Choose</option>
                {(c.reasons.qcCause || []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </Select></FormControl>
            {Number(rej.useAsIs) > 0 && (
              <CustomerOk v={rej} set={(k, val) => setRej((x) => ({ ...x, [k]: val }))} testId="rej" />
            )}
          </Box>
        )}
      </ReasonDialog>

      <ReasonDialog
        isOpen={!!undoDec}
        title={undoDec ? `Cancel the decision on entry ${undoDec.entryNo}?` : ""}
        prompt="Its rejected wait for a decision again. Say why."
        placeholder="e.g. Counted the sorted twice"
        confirmLabel="Cancel the decision"
        closeLabel="Back"
        onClose={() => setUndoDec(null)}
        onConfirm={async (reason) => { await post(`qc/decision/${idOf(undoDec)}/cancel`, { reason }); setUndoDec(null); }}
      />

      <ReasonDialog
        isOpen={cancelNo !== null}
        title={`Cancel entry ${cancelNo}?`}
        prompt={c.flow ? "The whole count goes, its material with it, and it is counted again. Say why." : "Its material goes back: the board into the work in process, the floor items to the floor. Say why."}
        placeholder="e.g. Counted twice"
        confirmLabel="Cancel the entry"
        closeLabel="Back"
        onClose={() => setCancelNo(null)}
        onConfirm={async (reason) => { await post(`entries/${cancelNo}/cancel`, { reason }); setCancelNo(null); }}
      />
    </Box>
  );
}
