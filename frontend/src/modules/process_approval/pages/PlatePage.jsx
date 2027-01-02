import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, HStack, Input, Link, Radio, RadioGroup, Skeleton, Text, Textarea, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import { DocPage, FieldGrid, FieldSection, ItemsGrid, ReasonDialog, StatusIndicator } from "../../../shared/doc";
import FlowConnections from "../../../shared/doc/FlowConnections";
import { ERP } from "../../../shared/erp/erpTokens";
import StepBar from "../../inventory/components/StepBar";
import useStepView from "../../inventory/hooks/useStepView";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import useReasons from "../../../hooks/useReasons";
import { usePermission } from "../../../hooks/usePermission";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { isDesignerUser, useDesignerChoice, useMayEditCompleted } from "../../../shared/roleRules";
import { useUser } from "../../../Admin/context/UserContext";
import { getSobIdDisplay } from "../../../utils/dataUtils";
import { StepQcDialog, StepQcPanel } from "../components/StepQc";

/**
 * A Printing Plate or Coating Plate (owner 2026-12-25: the old forms removed; "make like the inventory step flow UI"):
 * the inventory documents' page (as Purchase Order / Vendor RFQ): the head with the number, its status pill and the one
 * button that sends it on, the clickable steps Details > Sent > Reply (No reply) > Received > Ready (a step
 * clicked shows what happened there), the sections, and the connected documents on the right. Only the step it is at
 * asks for its fields; a step done is read only. Extra plates are added at any time, also after it is received (the
 * server takes only those then). Used as the page (…/update/:id) and as the lists' and Audit's View (isReadOnly)
 */
const KINDS = {
  printing: { path: "printing-plate", words: "printing plate", title: "Printing Plate", machineField: "printingPlateMachine", machineKind: "printing", right: "printingPlate", list: "/admin/printing-plate" },
  coating: { path: "coating-plate", words: "coating plate", title: "Coating Plate", machineField: "coatingPlateMachine", machineKind: "coating", right: "coatingPlate", list: "/admin/coating-plate" },
};
const SENT = ["Sent to Vendor", "Viewed"];
const COLOURS = [["c", "Cyan"], ["m", "Magenta"], ["y", "Yellow"], ["k", "Black"]];
// The head pill's colour (the lists' tones)
const STATUS_TONE = { "Not Sent": "gray", "Sent to Vendor": "blue", Viewed: "blue", "Vendor Response Received": "orange", Done: "green", Cancelled: "red" };
const TOOL_WORDS = { inspect: ["To inspect", "orange"], ready: ["Ready", "green"], issued: ["Issued (in use)", "blue"], damaged: ["Damaged", "red"], refurbish: ["Refurbish required", "orange"], retired: ["Retired", "gray"] };
const CDR_PDF = /\.(cdr|pdf)$/i;

// The form's boxes as the SOB / inventory pages' (grey control, 28px, 13px)
const ctl = { size: "sm", h: "28px", bg: ERP.control, border: "none", borderRadius: ERP.radius, fontSize: "13px", _focusVisible: { boxShadow: "0 0 0 1px #275B9B" } };
const selectStyle = { height: "28px", fontSize: "13px", backgroundColor: ERP.control, border: "none", borderRadius: ERP.radius };
const idOf = (x) => (x && typeof x === "object" ? x._id ?? x.id ?? "" : x ?? "");
const docOf = (res) => res?.data?.data ?? res?.data ?? null;
const today = () => new Date().toLocaleDateString("en-CA");
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const day = (v) => (v ? new Date(`${String(v).slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const inkName = (i) => (typeof i === "object" ? i?.materialName || i?.name || "" : "");
const sideWords = (s) => {
  const parts = COLOURS.filter(([c]) => s?.colors?.[c]).map(([c]) => c.toUpperCase());
  for (const i of s?.pantoneInkCodes || []) parts.push(inkName(i) || "Pantone");
  if (s?.colors?.pantone && !(s?.pantoneInkCodes || []).length) parts.push("Pantone");
  return parts.length ? parts.join(", ") : "—";
};
// The plates a side needs from what the job prints there: one a colour (C, M, Y, K) and one a Pantone ink
const platesFrom = (artworks, side) => {
  const key = side === "front" ? "printingFrontSide" : "printingBackSide";
  const cmyk = COLOURS.filter(([c]) => artworks.some((a) => a[key]?.colors?.[c])).length;
  const inks = new Set(artworks.flatMap((a) => (a[key]?.pantoneInkCodes || []).map((i) => idOf(i)).filter(Boolean)));
  const pantone = inks.size || (artworks.some((a) => a[key]?.colors?.pantone) ? 1 : 0);
  return cmyk + pantone;
};
const fileNameOk = (name, link) => {
  if (String(name || "").trim()) return CDR_PDF.test(String(name).trim());
  try { return CDR_PDF.test(decodeURIComponent(new URL(link).pathname)); } catch { return false; }
};
const omit = (o, keys) => Object.fromEntries(Object.entries(o).filter(([key]) => !keys.includes(key)));
const isUrl = (v) => { try { return ["http:", "https:"].includes(new URL(String(v).trim()).protocol); } catch { return false; } };

/**
 * The step the plate is at, on the one flow of the five kinds (owner 2026-12-26: 1 Details, 2 Sent, 3 Received, 4 QC,
 * 5 Ready; 6 = every step done; 0 cancelled), from the server's stage: not sent 1; with the vendor (a remake too) 2;
 * received, to check 4 (QC); checked 6, or 5 while its tool is to inspect (the setting on) or damaged
 */
const stepOf = (p, toolCondition) => {
  if (!p) return 1;
  if (p.plateStatus === "Cancelled" || Number(p.status) === 3 || p.stage === 0) return 0;
  const stage = p.stage ?? (p.plateStatus === "Done" ? 6 : SENT.includes(p.plateStatus) || p.plateStatus === "Vendor Response Received" ? 2 : 1);
  if (stage === 3) return 4;
  if (stage === 6) return toolCondition === "inspect" || toolCondition === "damaged" ? 5 : 6;
  return stage;
};
/** The last step a cancelled plate had reached (those stay clickable) */
const reachedOf = (p) => {
  const logs = p?.plateLogs || [];
  if (logs.some((l) => l.action === "Marked Received")) return 3;
  if (logs.some((l) => /^Sent to Vendor/.test(l.action || ""))) return 2;
  return 1;
};

export default function PlatePage({ kind, id: propId, isReadOnly = false, initialEditReasons, onClose, onSaved }) {
  const k = KINDS[kind];
  const printing = kind === "printing";
  const params = useParams();
  const id = propId || params.id;
  const location = useLocation();
  const toast = useToast();
  const { user } = useUser();
  const { hasPermission } = usePermission();
  const chooseAnyDesigner = useDesignerChoice();
  const mayTakeBack = useMayEditCompleted("step");
  const editReasons = initialEditReasons || location?.state?.editReasons;
  const reasons = useReasons("extra_plate", { document: k.right });
  const { data: lists, loading: listsLoading } = useMultipleDropdowns({
    vendors: { endpoint: "/vendor/dropdown", params: {} },
    users: { endpoint: "/user/dropdown", params: {} },
    machines: { endpoint: "/machine", params: { limit: 500 } },
  });
  const vendors = (lists.vendors || []).filter((v) => v.vendorName);
  const machines = (lists.machines || []).filter((m) => (m.operationKinds || []).includes(k.machineKind));

  const [p, setP] = useState(null);
  const [form, setForm] = useState(null);
  const [send, setSend] = useState(null);
  const [extras, setExtras] = useState([]);
  const [adding, setAdding] = useState(null);
  const [tool, setTool] = useState(null);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(null);
  const [inspectResult, setInspectResult] = useState("inspect_ok");

  // The plate as the server keeps it: the page's boxes start from it again after every action
  const take = useCallback((d) => {
    setP(d);
    setForm({
      vendorId: idOf(d.vendorName), machineId: d[`${k.machineField}Id`] || "", designerId: idOf(d.designerId) || "",
      designerName: typeof d.designerName === "string" ? d.designerName : d.designerName?.name || "",
      // A plate kept with no counts (moved from the old app) starts from its colours, saved with the page
      ...(() => {
        const arts = d.jobCardNo?.artWorkDetails || [];
        const none = !isReadOnly && !Number(d.noOfFrontPlate) && !Number(d.noOfBackPlate) && d.plateStatus === "Not Sent";
        return { front: none ? platesFrom(arts, "front") : d.noOfFrontPlate ?? 0, back: none ? platesFrom(arts, "back") : d.noOfBackPlate ?? 0 };
      })(),
      noOfPlate: d.noOfPlate ?? 0,
      coatings: (d.coatingPlates || []).map((c) => ({ _id: c._id, name: c.name, noOfPlate: c.noOfPlate })),
    });
    setSend({ fileUrl: d.plateFileUrl || "", fileName: d.plateFileName || "", requirements: d.plateRequirements || "" });
    setExtras((d.extraRows || []).map((e, i) => ({ ...e, key: `kept-${i}` })));
    setAdding(null);
    setErrors({});
  }, [k.machineField, isReadOnly]);
  const load = useCallback(() => apiClient.get(`/${k.path}/${id}?status=all`).then((res) => take(docOf(res))).catch(() => setP(false)), [id, k.path, take]);
  useEffect(() => { if (id) load(); }, [id, load]);
  // Its tool, once received (the Tool master): where it stands for the next job
  const toolId = idOf(p?.tool);
  const loadTool = useCallback(() => (toolId ? apiClient.get(`/inventory/tools/${toolId}`).then((res) => setTool(docOf(res))).catch(() => setTool(null)) : setTool(null)), [toolId]);
  useEffect(() => { loadTool(); }, [loadTool, p?.plateStatus]);

  // The designer: who is a designer; one without designer_chooseAny names only themselves (the server checks it too)
  const designers = useMemo(() => {
    const all = (lists.users || []).filter(isDesignerUser);
    if (!chooseAnyDesigner && user && all.some((u) => u._id === user._id)) return all.filter((u) => u._id === user._id);
    return all;
  }, [lists.users, chooseAnyDesigner, user]);

  // The steps, as the inventory documents': a finished step clicked shows what happened there (the list's popup keeps
  // the step in its own state, the page in ?step=)
  const currentStep = stepOf(p, tool?.condition);
  const stepView = useStepView({
    currentStep: currentStep || 1, maxStep: 5, reachedStep: reachedOf(p), isCancelled: currentStep === 0, loaded: !!p,
    isDirty: false, local: !!propId,
  });

  if (p === false) return <Text p={4} fontSize="sm">This {k.words} could not be read.</Text>;
  if (!p || !form || !send) return <Skeleton h="200px" m={4} />;

  const status = p.plateStatus;
  const cancelled = currentStep === 0;
  const received = status === "Done";
  const toQc = currentStep === 4;
  const mayEdit = !isReadOnly && hasPermission(`${k.right}_update`);
  const detailsOpen = mayEdit && !received && !cancelled;
  // After receipt the server takes extra plates from who may change completed steps (completedStep_edit)
  const extrasOpen = mayEdit && !cancelled && (!received || mayTakeBack);
  const extrasWhy = mayEdit && !cancelled && received && !mayTakeBack ? "Received: extra plates are added by who may change completed steps (completedStep_edit)" : "";
  const toolCondition = tool?.condition;
  const replies = p.vendorResponses || [];
  const logs = p.plateLogs || [];
  const sendLogs = logs.filter((l) => /^Sent to Vendor/.test(l.action || ""));
  const rounds = sendLogs.length;
  const receivedLog = [...logs].reverse().find((l) => l.action === "Marked Received");
  const machine = machines.find((m) => m._id === form.machineId) || (form.machineId ? { _id: form.machineId, machineName: p[k.machineField] } : null);
  const plateSize = machine ? [machine.plateSizeLength, machine.plateSizeWidth].filter(Boolean).join(" x ") : "";
  const vendor = vendors.find((v) => v._id === form.vendorId);
  const vendorName = vendor?.vendorName || p.vendorName?.vendorName || p.vendorName?.name || "";
  const designerName = (lists.users || []).find((u) => u._id === form.designerId)?.name || form.designerName || "";
  const set = (key, value) => { setForm((f) => ({ ...f, [key]: value })); setErrors((e) => ({ ...e, [key]: "" })); };
  const setS = (key, value) => { setSend((s) => ({ ...s, [key]: value })); setErrors((e) => ({ ...e, [key]: "" })); };
  const artworks = p.jobCardNo?.artWorkDetails || [];
  const totalPlates = printing ? Number(form.front || 0) + Number(form.back || 0) : form.coatings.length ? form.coatings.reduce((t, c) => t + Number(c.noOfPlate || 0), 0) : Number(form.noOfPlate || 0);

  // What changed on the page (Save is offered only then)
  const was = {
    vendorId: idOf(p.vendorName), machineId: p[`${k.machineField}Id`] || "", designerId: idOf(p.designerId) || "",
    front: p.noOfFrontPlate ?? 0, back: p.noOfBackPlate ?? 0, noOfPlate: p.noOfPlate ?? 0,
  };
  const detailsChanged = detailsOpen && (["vendorId", "machineId", "designerId"].some((f) => String(form[f] || "") !== String(was[f] || ""))
    || (printing ? Number(form.front) !== Number(was.front) || Number(form.back) !== Number(was.back)
      : form.coatings.length ? form.coatings.some((c, i) => Number(c.noOfPlate) !== Number(p.coatingPlates[i]?.noOfPlate)) : Number(form.noOfPlate) !== Number(was.noOfPlate)));
  const extrasChanged = JSON.stringify(extras.map((e) => omit(e, ["key"]))) !== JSON.stringify(p.extraRows || []);
  const changed = detailsChanged || extrasChanged;

  // ---------------------------------------------------------------- checks (said under the box, after a button)
  const detailErrors = () => {
    const e = {};
    if (printing) {
      for (const f of ["front", "back"]) if (!(Number.isInteger(Number(form[f])) && Number(form[f]) >= 0 && Number(form[f]) <= 99)) e[f] = "A whole number from 0 to 99.";
      if (!e.front && !e.back && Number(form.front) + Number(form.back) < 1) e.front = "At least one plate, front or back.";
    } else if (form.coatings.length) {
      form.coatings.forEach((c, i) => { if (!(Number.isInteger(Number(c.noOfPlate)) && Number(c.noOfPlate) >= 1 && Number(c.noOfPlate) <= 9)) e[`coating${i}`] = "A whole number from 1 to 9."; });
    } else if (!(Number.isInteger(Number(form.noOfPlate)) && Number(form.noOfPlate) >= 1 && Number(form.noOfPlate) <= 99)) e.noOfPlate = "A whole number from 1 to 99.";
    return e;
  };
  const sendErrors = () => {
    const e = detailErrors();
    if (!form.vendorId) e.vendorId = "Choose the vendor.";
    if (!form.machineId) e.machineId = "Choose the machine: the plate size comes from it.";
    if (!form.designerId) e.designerId = "Choose the designer.";
    if (!isUrl(send.fileUrl)) e.fileUrl = "Give the file's link (Google Drive).";
    else if (!fileNameOk(send.fileName, send.fileUrl)) e.fileName = "The file name ends in .cdr or .pdf.";
    return e;
  };

  // ---------------------------------------------------------------- saving
  const body = () => {
    const b = { _editReasons: editReasons || undefined };
    if (detailsOpen) {
      Object.assign(b, { vendorName: form.vendorId || null, [k.machineField]: form.machineId || null, designerName: form.designerId || undefined });
      if (printing) Object.assign(b, { noOfFrontPlate: Number(form.front), noOfBackPlate: Number(form.back) });
      else if (form.coatings.length) b.coatingPlates = form.coatings.map((c) => ({ _id: c._id, noOfPlate: Number(c.noOfPlate) }));
      else b.noOfPlate = Number(form.noOfPlate);
    }
    if (extrasChanged) b.extras = extras.map((e) => omit(e, ["key", "designerName", "inkNames"]));
    return b;
  };
  const run = async (fn, done) => {
    setBusy(true);
    try {
      const res = await fn();
      const d = docOf(res);
      if (d) take(d); else await load();
      toast({ title: "Done", description: done, status: "success", duration: 3000, isClosable: true });
      onSaved?.();
      return true;
    } catch (err) {
      toast({ title: "Not done", description: err?.message || "Not saved", status: "error", duration: 6000, isClosable: true });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const e = detailsOpen ? detailErrors() : {};
    setErrors(e);
    if (Object.keys(e).length) return;
    run(() => apiClient.put(`/${k.path}/${id}`, body()), `${p.number} saved`);
  };
  const sendNow = async () => {
    const e = sendErrors();
    setErrors(e);
    if (Object.keys(e).length) return;
    // Its details first (vendor, machine, designer, counts), then the send itself
    if (changed && !(await run(() => apiClient.put(`/${k.path}/${id}`, body()), `${p.number} saved`))) return;
    // No "Goes to" (owner 2026-12-25): the vendor's email gets it when the vendor has one; none, it is sent all the same
    run(() => apiClient.post(`/${k.path}/${id}/send-plate`, {
      vendorName: form.vendorId, emailRecipients: { sendToVendor: !!vendor?.email, sendToManual: false, manualEmail: "" },
      plateFileUrl: send.fileUrl.trim(), fileName: send.fileName.trim() || null, plateRequirements: send.requirements.trim() || null,
    }), `${p.number} sent to ${vendor?.vendorName || "the vendor"}${rounds ? ` (round ${rounds + 1})` : ""}`);
  };
  const markReceived = async (note) => {
    if (changed) {
      const ok = await run(() => apiClient.put(`/${k.path}/${id}`, body()), `${p.number} saved`);
      if (!ok) throw new Error("Its changes were not saved: see the message");
    }
    const res = await apiClient.post(`/${k.path}/${id}/mark-received`, { vendorName: form.vendorId || undefined, reason: note || undefined });
    take(docOf(res));
    setAsk(null);
    onSaved?.();
    toast({ title: "Received", description: `${p.number}: the ${k.words} came in. Check it next (QC)`, status: "success", duration: 4000, isClosable: true });
  };
  const takeBack = async (reason) => {
    const res = await apiClient.post(`/${k.path}/${id}/undo-received`, { reason });
    take(docOf(res));
    setAsk(null);
    onSaved?.();
  };
  const toolMove = async (note) => {
    const action = toolCondition === "damaged" ? "repaired" : inspectResult;
    const res = await apiClient.post(`/inventory/tools/${toolId}/move`, { action, note: note || null });
    setTool(docOf(res));
    setAsk(null);
    toast({ title: "Saved", description: `${tool.code}: ${TOOL_WORDS[docOf(res)?.condition]?.[0] || docOf(res)?.condition}`, status: "success", duration: 3000, isClosable: true });
  };

  // ---------------------------------------------------------------- extra plates
  const inks = (side) => {
    const seen = new Map();
    for (const a of artworks) for (const i of a[side === "front" ? "printingFrontSide" : "printingBackSide"]?.pantoneInkCodes || []) if (idOf(i)) seen.set(idOf(i), inkName(i));
    return [...seen.entries()];
  };
  const newRow = () => setAdding({
    date: today(), designerId: designers.some((u) => u._id === user?._id) ? user._id : form.designerId || "", side: "front", colour: "k", ink: "", qty: "1", count: "1", reason: "", note: "",
  });
  const addRow = () => {
    const a = adding;
    const e = {};
    if (!a.date) e.addDate = "Give the date.";
    else if (a.date > today()) e.addDate = "Not a day still to come.";
    if (!a.reason) e.addReason = "Choose why.";
    else if (reasons.find(a.reason)?.needsNote && !a.note.trim()) e.addReason = "Say why in words for this reason.";
    const n = printing ? a.qty : a.count;
    if (!(Number.isInteger(Number(n)) && Number(n) >= 1 && Number(n) <= 99)) e.addQty = "A whole number from 1 to 99.";
    if (printing && a.colour === "pantone" && !a.ink) e.addInk = "Choose the Pantone ink.";
    setErrors(e);
    if (Object.keys(e).length) return;
    const reason = a.note.trim() ? `${a.reason}: ${a.note.trim()}` : a.reason;
    const name = (lists.users || []).find((u) => u._id === a.designerId)?.name || "";
    const row = printing
      ? { date: a.date, designerId: a.designerId || null, designerName: name, side: a.side, colour: a.colour, qty: Number(a.qty), inkIds: a.colour === "pantone" ? [a.ink] : [], inkNames: a.colour === "pantone" ? [inks(a.side).find(([i]) => i === a.ink)?.[1] || ""] : [], reason }
      : { date: a.date, designerId: a.designerId || null, designerName: name, count: Number(a.count), reason };
    setExtras((x) => [...x, { ...row, key: `new-${Date.now()}` }]);
    setAdding(null);
  };
  const extraTotal = extras.reduce((t, e) => t + Number(printing ? e.qty : e.count), 0);

  // ---------------------------------------------------------------- the head: one button sends it on
  const noRight = mayEdit ? "" : `You do not have the right to change ${k.words}s (${k.right}_update)`;
  const nextStep = cancelled || isReadOnly ? null
    : !received && currentStep === 1 ? { label: "Send to vendor", onClick: sendNow, tooltip: noRight, isDisabled: !!noRight, testId: "plate-send" }
      : !received ? { label: "Mark received", onClick: () => setAsk("received"), tooltip: noRight, isDisabled: !!noRight, testId: "plate-received" }
        : toQc ? { label: "QC check", onClick: () => setAsk("qc"), tooltip: noRight, isDisabled: !!noRight, testId: "plate-qc" }
        // Finished in the old app, which made no tool: added by one press
        : !toolId ? { label: "Add to tools", onClick: () => run(() => apiClient.post(`/${k.path}/${id}/add-tool`, {}), `${p.number}: its tool is ready`), tooltip: noRight, isDisabled: !!noRight, testId: "plate-add-tool" }
        : toolCondition === "inspect" || toolCondition === "damaged"
          ? { label: toolCondition === "damaged" ? "Repaired" : "Inspect tool", onClick: () => { setInspectResult("inspect_ok"); setAsk("tool"); }, tooltip: hasPermission("machine_update") ? "" : "You do not have the right to move tools (machine_update)", isDisabled: !hasPermission("machine_update"), testId: "plate-inspect" }
          : null;
  // Changes on the page: Save is the main button (as the inventory documents'; a keystroke never sends or receives),
  // the next step beside it (it saves them first)
  const saveAction = !isReadOnly && mayEdit && !cancelled && changed ? { label: "Save", onClick: save, isLoading: busy, testId: "plate-save" } : null;
  const primaryAction = saveAction || (nextStep ? { ...nextStep, isLoading: busy } : null);
  const extraActions = [
    saveAction && nextStep && { ...nextStep, isLoading: busy },
    // Sent already: sent again (a lost mail, a new file) without going back
    !isReadOnly && mayEdit && !received && !cancelled && currentStep > 1 && { label: "Send again", onClick: sendNow, testId: "plate-send-again" },
    !isReadOnly && received && { label: "Take back", onClick: () => setAsk("takeBack"), isDisabled: !mayTakeBack, tooltip: "Taken back by who may change completed steps (completedStep_edit)", testId: "plate-take-back" },
    onClose && { label: "Close", onClick: onClose, testId: "plate-close" },
  ].filter(Boolean);

  // ---------------------------------------------------------------- the steps (one flow for the five kinds, owner 2026-12-26)
  const steps = [
    { step: 1, label: "Details" },
    { step: 2, label: "Sent" },
    { step: 3, label: "Received" },
    { step: 4, label: "QC" },
    { step: 5, label: "Ready" },
  ];
  const lastCheck = (p.qc?.checks || []).filter((c) => !c.cancelledAt).at(-1);
  const metaOf = (s) => (s === 1 ? { at: p.createdAt, by: p.createdBy?.name }
    : s === 2 ? { at: sendLogs.at(-1)?.timestamp, by: sendLogs.at(-1)?.performedByName }
      : s === 3 ? { at: receivedLog?.timestamp, by: receivedLog?.performedByName }
        : s === 4 ? { at: lastCheck?.decidedAt, by: lastCheck?.byName } : { at: tool?.updatedAt });
  // What the page shows: the step clicked, else where it stands now (what is asked at it with what it follows from)
  const viewed = stepView.viewStep;
  const shown = viewed ? [viewed] : cancelled ? [1, 2] : currentStep === 1 ? [1, 2] : currentStep === 2 ? [2, 3] : currentStep === 4 ? [3, 4] : [4, 5];

  // ---------------------------------------------------------------- sections
  const input = (testId, value, onChange, props = {}) => <Input {...ctl} value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} {...props} />;
  const select = (testId, value, onChange, options, props = {}) => (
    <Box data-testid={testId}>
      <CustomSelect style={selectStyle} value={value} onChange={(e) => onChange(e.target.value)} {...props}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </CustomSelect>
    </Box>
  );
  const named = (list, value, fallback) => (value && !list.some(([v]) => v === value) ? [...list, [value, fallback || "—"]] : list);

  const detailsMode = detailsOpen ? "edit" : "read";
  const detailsSection = (
    <FieldSection label="Plate details" key="details" data-testid="plate-section-details">
      <FieldGrid mode={detailsMode} errors={errors} emptyText="—" columns={[
        [
          { name: "vendorId", label: "Vendor", required: detailsOpen, value: vendorName, type: "custom",
            render: () => select("plate-vendor", form.vendorId, (v) => set("vendorId", v), named(vendors.map((v) => [v._id, v.vendorName]), form.vendorId, vendorName), { isSearchable: true, isLoading: listsLoading, placeholder: "Choose the vendor" }) },
          { name: "jobSheet", label: "Job Sheet", editable: false, value: p.jobCardNo?.jobCardNo },
        ],
        [
          { name: "machineId", label: "Machine", required: detailsOpen, value: machine?.machineName, type: "custom",
            render: () => select("plate-machine", form.machineId, (v) => set("machineId", v), named(machines.map((m) => [m._id, m.machineName]), form.machineId, p[k.machineField]), { isSearchable: true, isLoading: listsLoading, placeholder: "Choose the machine" }) },
          { name: "sob", label: "SOB", editable: false, value: getSobIdDisplay(p.jobCardNo) },
        ],
        [
          { name: "plateSize", label: "Plate size", editable: false, value: plateSize, display: <Text as="span" data-testid="plate-size">{plateSize || "—"}</Text> },
          { name: "paper", label: "Paper size", editable: false, value: p.jobCardNo?.jobPaperSize },
        ],
        [
          { name: "designerId", label: "Designer", required: detailsOpen, value: designerName, type: "custom",
            render: () => select("plate-designer", form.designerId, (v) => set("designerId", v), named(designers.map((u) => [u._id, u.name]), form.designerId, form.designerName), { isLoading: listsLoading, placeholder: "Choose the designer" }) },
          !printing && { name: "plateType", label: "Plate type", editable: false, value: p.plateType || "Coating Plate" },
          { name: "total", label: "Plates in all", editable: false, value: String(totalPlates), display: <Text as="span" data-testid="plate-total">{`${totalPlates}${extraTotal ? ` + ${extraTotal} extra` : ""}`}</Text> },
        ].filter(Boolean),
      ]} />
      {printing && (
        <Box mt={4} data-testid="plate-artworks">
          <ItemsGrid mode="read" rows={artworks} rowKey={(a) => a.artWorkId} emptyText="No artwork on the Job Sheet" columns={[
            { key: "artwork", label: "Artwork", render: (a) => a.artWorkNo || a.artWorkNumber || "—" },
            { key: "product", label: "Product", render: (a) => a.productName || "—" },
            { key: "ups", label: "UPS", align: "right", render: (a) => a.ups ?? "—" },
            { key: "front", label: "Front colours", render: (a) => sideWords(a.printingFrontSide) },
            { key: "back", label: "Back colours", render: (a) => sideWords(a.printingBackSide) },
          ]} />
        </Box>
      )}
      <Box mt={4}>
        <FieldGrid mode={detailsMode} errors={errors} emptyText="—" columns={printing ? [
          [{ name: "front", label: "Front plates", required: detailsOpen, value: String(form.front), type: "custom", render: () => input("plate-front", form.front, (v) => set("front", v), { type: "number", min: 0, max: 99 }) }],
          [{ name: "back", label: "Back plates", required: detailsOpen, value: String(form.back), type: "custom", render: () => input("plate-back", form.back, (v) => set("back", v), { type: "number", min: 0, max: 99 }) }],
        ] : form.coatings.length ? form.coatings.map((c, i) => [{
          name: `coating${i}`, label: `${c.name} plates`, required: detailsOpen, value: String(c.noOfPlate), type: "custom",
          render: () => input(`plate-coating-${i}`, c.noOfPlate, (v) => { setForm((f) => ({ ...f, coatings: f.coatings.map((x, j) => (j === i ? { ...x, noOfPlate: v } : x)) })); setErrors((x) => ({ ...x, [`coating${i}`]: "" })); }, { type: "number", min: 1, max: 9 }),
        }]) : [[{ name: "noOfPlate", label: "Coating plates", required: detailsOpen, value: String(form.noOfPlate), type: "custom", render: () => input("plate-coating", form.noOfPlate, (v) => set("noOfPlate", v), { type: "number", min: 1, max: 99 }) }]]} />
      </Box>
    </FieldSection>
  );

  const sendSection = (
    <FieldSection label={rounds ? `Sent to vendor (${rounds} time${rounds > 1 ? "s" : ""})` : "Send to vendor"} key="send" data-testid="plate-section-send">
      <FieldGrid mode={detailsMode} errors={errors} emptyText="—" columns={[
        [
          { name: "fileUrl", label: "File link (Google Drive)", required: detailsOpen && currentStep === 1, value: send.fileUrl, type: "custom",
            display: send.fileUrl ? <Link href={send.fileUrl} isExternal color="#275B9B" data-testid="plate-file-url">{send.fileUrl}</Link> : null,
            render: () => input("plate-file-url", send.fileUrl, (v) => setS("fileUrl", v), { placeholder: "https://drive.google.com/…" }) },
          { name: "fileName", label: "File name (.cdr / .pdf)", value: send.fileName, type: "custom",
            render: () => input("plate-file-name", send.fileName, (v) => setS("fileName", v), { placeholder: "Read from the link when it ends in .cdr or .pdf" }) },
        ],
        [{ name: "requirements", label: "Requirements", value: send.requirements, type: "custom", fullWidth: true,
          render: () => <Textarea {...ctl} h="auto" rows={2} value={send.requirements} onChange={(e) => setS("requirements", e.target.value)} data-testid="plate-requirements" /> }],
      ]} />
      {/* Our stock at the vendor (owner 2026-12-26): what this one takes, what is left */}
      {p.vendorStock?.tracked && <Box mt={3}><StepQcPanel step={{ ...p, qc: { ...p.qc, checks: [] } }} /></Box>}
    </FieldSection>
  );

  const replySection = (
    <FieldSection label="Vendor reply" key="reply" data-testid="plate-section-reply">
      {replies.length ? (
        <Box data-testid="plate-replies">
          <ItemsGrid mode="read" rows={replies} rowKey={(r) => r._id} columns={[
            { key: "when", label: "When", render: (r) => when(r.receivedAt) },
            { key: "from", label: "From", render: (r) => r.emailFrom || "—" },
            { key: "comments", label: "Comments", render: (r) => r.comments || "—" },
            { key: "file", label: "File", render: (r) => (r.fileUrl ? <Link color="#275B9B" href={r.fileUrl} isExternal>Open</Link> : "—") },
          ]} />
        </Box>
      ) : <Text fontSize="12px" color={ERP.light}>{currentStep === 1 ? "Not sent yet." : "No reply yet. A plate ordered by phone is marked received without one."}</Text>}
    </FieldSection>
  );

  const receivedSection = (
    <FieldSection label="Received" key="received" data-testid="plate-section-received">
      {received || receivedLog ? (
        <Box data-testid="plate-received-info">
          <FieldGrid mode="read" emptyText="—" columns={[
            [{ name: "receivedAt", label: "Received", value: when(receivedLog?.timestamp) }],
            [{ name: "receivedBy", label: "By", value: receivedLog?.performedByName }],
            [{ name: "receivedNote", label: "Note", value: receivedLog?.comments }],
          ]} />
        </Box>
      ) : <Text fontSize="12px" color={ERP.light}>{cancelled ? "Cancelled." : "Not received yet."}</Text>}
    </FieldSection>
  );

  const toolSection = (
    <FieldSection label="Tool" key="tool" data-testid="plate-section-tool">
      {received && tool ? (
        <Box data-testid="plate-tool">
          <FieldGrid mode="read" emptyText="—" columns={[
            [{ name: "toolCode", label: "Tool", value: tool.code }],
            [{ name: "toolCondition", label: "Condition", value: TOOL_WORDS[toolCondition]?.[0] || toolCondition,
              display: <Box as="span" data-testid="plate-tool-condition"><StatusIndicator indicator={{ label: TOOL_WORDS[toolCondition]?.[0] || toolCondition, color: TOOL_WORDS[toolCondition]?.[1] || "gray" }} /></Box> }],
            [{ name: "toolUses", label: "Used", value: `${Number(tool.usageCount || 0).toLocaleString("en-IN")} times` }],
            [{ name: "toolWhere", label: "Now", value: toolCondition === "issued" ? `Issued to ${tool.issuedTo || "a job"}`
              : toolCondition === "inspect" ? (Number(tool.usageCount || 0) > 0 ? "Back from its job: inspect it before the next one" : "New: inspect it before its first job")
                : toolCondition === "ready" ? "Ready for the next job" : "" }],
          ]} />
        </Box>
      ) : <Text fontSize="12px" color={ERP.light}>{received ? "No tool registered for it." : "Its tool is registered in Master › Tools once it is received."}</Text>}
    </FieldSection>
  );
  const qcSection = (
    <FieldSection label="QC" key="qc" data-testid="plate-section-qc">
      {p.qc?.checks?.length || p.vendorStock?.tracked ? <StepQcPanel step={p} />
        : <Text fontSize="12px" color={ERP.light}>{toQc ? `${p.qc?.pieces || totalPlates} to check: QC check` : received ? "Received before QC was a step." : "Checked once it is received."}</Text>}
    </FieldSection>
  );
  const bodies = { 1: [detailsSection], 2: [sendSection, replySection], 3: [receivedSection], 4: [qcSection], 5: [toolSection] };

  const extrasSection = (
    <FieldSection label={extraTotal ? `Extra plates (${extraTotal})` : "Extra plates"} data-testid="plate-section-extras">
      <Box data-testid="plate-extras">
        <ItemsGrid mode="read" rows={extras} rowKey={(e) => e.key} emptyText="None" columns={[
          { key: "date", label: "Date", render: (e) => day(e.date) },
          { key: "designer", label: "Designer", render: (e) => e.designerName || "—" },
          printing && { key: "side", label: "Side and colour", render: (e) => `${e.side === "back" ? "Back" : "Front"} ${e.colour === "pantone" ? (e.inkNames || []).filter(Boolean).join(", ") || "Pantone" : COLOURS.find(([c]) => c === e.colour)?.[1] || e.colour}` },
          { key: "plates", label: "Plates", align: "right", render: (e) => (printing ? e.qty : e.count) },
          { key: "why", label: "Why", render: (e) => e.reason || "—" },
          extrasOpen && { key: "remove", label: "", render: (e) => <Link fontSize="12px" color="red.500" onClick={() => setExtras((x) => x.filter((y) => y.key !== e.key))} aria-label="Remove this line">Remove</Link> },
        ].filter(Boolean)} />
      </Box>
      {adding && (
        <Box mt={3} data-testid="plate-extra-new">
          <FieldGrid mode="edit" errors={errors} columns={[
            [{ name: "addDate", label: "Date", required: true, type: "custom", render: () => input("plate-extra-date", adding.date, (v) => setAdding({ ...adding, date: v }), { type: "date", max: today() }) }],
            [{ name: "addDesigner", label: "Designer", type: "custom", render: () => select("plate-extra-designer", adding.designerId, (v) => setAdding({ ...adding, designerId: v }), designers.map((u) => [u._id, u.name]), { placeholder: "Designer" }) }],
            ...(printing ? [
              [{ name: "addSide", label: "Side", required: true, type: "custom", render: () => select("plate-extra-side", adding.side, (v) => setAdding({ ...adding, side: v, ink: "" }), [["front", "Front"], ["back", "Back"]]) }],
              [{ name: "addColour", label: "Colour", required: true, type: "custom", render: () => select("plate-extra-colour", adding.colour, (v) => setAdding({ ...adding, colour: v, ink: "" }), [...COLOURS, ["pantone", "Pantone"]]) }],
              ...(adding.colour === "pantone" ? [[{ name: "addInk", label: "Pantone ink", required: true, type: "custom",
                render: () => select("plate-extra-ink", adding.ink, (v) => setAdding({ ...adding, ink: v }), inks(adding.side).map(([i, nm]) => [i, nm || "Pantone"]), { placeholder: inks(adding.side).length ? "Choose the ink" : "No Pantone on this side" }) }]] : []),
            ] : []),
            [{ name: "addQty", label: "Plates", required: true, type: "custom", render: () => input("plate-extra-qty", printing ? adding.qty : adding.count, (v) => setAdding({ ...adding, [printing ? "qty" : "count"]: v }), { type: "number", min: 1, max: 99 }) }],
            [{ name: "addReason", label: "Why", required: true, type: "custom", render: () => (
              <>
                {select("plate-extra-reason", adding.reason, (v) => setAdding({ ...adding, reason: v }), reasons.options.map((o) => [o.value, o.label]), { placeholder: "Choose why" })}
                {reasons.find(adding.reason)?.needsNote && <Box mt={1}>{input("plate-extra-note", adding.note, (v) => setAdding({ ...adding, note: v }), { placeholder: "Say why" })}</Box>}
              </>
            ) }],
          ]} />
        </Box>
      )}
      {extrasOpen && (
        <HStack mt={3} spacing={2}>
          {adding ? (
            <>
              <Button size="sm" variant="secondary" onClick={addRow} data-testid="plate-extra-add">Add this line</Button>
              <Button size="sm" variant="ghost" onClick={() => { setAdding(null); setErrors({}); }}>Leave it</Button>
            </>
          ) : <Button size="sm" variant="secondary" onClick={newRow} data-testid="plate-extra-open">Add extra plate</Button>}
        </HStack>
      )}
      {extrasWhy && (
        <Tooltip label={extrasWhy} hasArrow shouldWrapChildren><Button size="sm" variant="secondary" mt={3} isDisabled>Add extra plate</Button></Tooltip>
      )}
    </FieldSection>
  );

  const historySection = (
    <FieldSection label="History" data-testid="plate-section-history">
      <Box data-testid="plate-history">
        <ItemsGrid mode="read" rows={logs} rowKey={(l, i) => `${l.timestamp}-${i}`} emptyText="Nothing yet" columns={[
          { key: "when", label: "When", render: (l) => when(l.timestamp) },
          { key: "what", label: "What", render: (l) => l.action },
          { key: "who", label: "Who", render: (l) => l.performedByName || "—" },
          { key: "note", label: "Note", render: (l) => l.comments || "—" },
          { key: "file", label: "File", render: (l) => (l.fileUrl ? <Link color="#275B9B" href={l.fileUrl} isExternal>Open</Link> : "—") },
        ]} />
      </Box>
    </FieldSection>
  );

  // ---------------------------------------------------------------- the side panel: when it was made, sent, received
  const meta = [
    { key: "created", text: `Created by ${p.createdBy?.name || "someone"}`, at: p.createdAt },
    sendLogs.length > 0 && { key: "sent", text: `Sent to ${vendorName || "the vendor"} by ${sendLogs.at(-1).performedByName || "someone"}`, at: sendLogs.at(-1).timestamp },
    receivedLog && received && { key: "received", text: `Received, marked by ${receivedLog.performedByName || "someone"}`, at: receivedLog.timestamp },
    cancelled && { key: "cancelled", text: `Cancelled${p.cancelReason ? `: ${p.cancelReason}` : ""}`, at: p.updatedAt },
  ].filter(Boolean);
  const popup = !!onClose;

  return (
    <Box data-testid="plate-page">
      {!propId && <Helmet><title>{`${p.number} | ${k.title} | Parthoffset`}</title></Helmet>}
      <DocPage
        look="erp"
        breadcrumbs={[{ label: "Process Approval" }, { label: k.title, to: k.list }]}
        title={p.number}
        subtitle={[k.title, p.jobCardNo?.jobCardNo].filter(Boolean).join(" · ")}
        indicator={<Box as="span" data-testid="plate-status"><StatusIndicator indicator={toQc ? { label: "QC to do", color: "orange" } : { label: status, color: STATUS_TONE[status] || "gray" }} size="md" /></Box>}
        primaryAction={primaryAction}
        extraActions={extraActions}
        busy={busy}
        steps={(
          <Box px={{ base: 2, md: "36px" }} pt="15px" data-testid="plate-steps">
            <StepBar stepView={stepView} docType="plate" currentStatus={cancelled ? "cancelled" : status} steps={steps} doc={p} metaOf={metaOf} />
          </Box>
        )}
        sidebar={!popup}
        meta={meta}
        sideBelow={popup ? null : <FlowConnections id={id} />}
      >
        {shown.flatMap((s) => bodies[s])}
        {extrasSection}
        {historySection}
      </DocPage>

      <ReasonDialog
        isOpen={ask === "received"}
        title={`Mark received: ${p.number}`}
        prompt={`The ${k.words} came in. It is checked next (QC); its tool goes into Master › Tools once it passes${changed ? ". The changes on the page are saved first" : ""}.`}
        placeholder="Note (optional)"
        confirmLabel="Mark received"
        colorScheme="blue"
        minLength={0}
        onClose={() => setAsk(null)}
        onConfirm={markReceived}
      />
      <StepQcDialog isOpen={ask === "qc"} onClose={() => setAsk(null)} path={k.path} step={p} onDone={(d) => { if (d) take(d); else load(); setAsk(null); onSaved?.(); toast({ title: "Saved", description: `${p.number}: QC saved`, status: "success", duration: 3000, isClosable: true }); }} />
      <ReasonDialog
        isOpen={ask === "takeBack"}
        title={`Take back the receipt: ${p.number}`}
        prompt="It waits again as before it came in; its details can be changed again."
        placeholder="Why it is taken back"
        confirmLabel="Take back"
        onClose={() => setAsk(null)}
        onConfirm={takeBack}
      />
      <ReasonDialog
        isOpen={ask === "tool"}
        title={`${toolCondition === "damaged" ? "Repaired" : "Inspect"}: ${tool?.code || ""}`}
        placeholder={toolCondition === "damaged" ? "What was repaired" : inspectResult === "inspect_damaged" ? "What is damaged" : "Note (optional)"}
        confirmLabel="Save"
        colorScheme="blue"
        minLength={toolCondition === "damaged" || inspectResult === "inspect_damaged" ? 5 : 0}
        onClose={() => setAsk(null)}
        onConfirm={toolMove}
      >
        {toolCondition === "inspect" && (
          <RadioGroup size="sm" value={inspectResult} onChange={setInspectResult} mb={2}>
            <HStack spacing={4}><Radio value="inspect_ok" data-testid="plate-inspect-ok">OK: ready for the next job</Radio><Radio value="inspect_damaged">Damaged</Radio></HStack>
          </RadioGroup>
        )}
        {toolCondition === "damaged" && <Text fontSize="xs" mb={2}>It goes to inspection again after the repair.</Text>}
      </ReasonDialog>
    </Box>
  );
}
