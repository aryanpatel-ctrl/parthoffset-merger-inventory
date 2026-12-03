import { useEffect, useState } from "react";
import { Link as RouterLink, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, FormControl, FormLabel, Grid, HStack, Input, Link, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import DocTimeline from "../../../shared/doc/DocTimeline";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpFields, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { useDocTrail } from "../../order/components/DocTrail";
import { DocSteps, useEditing } from "../components/JobSheetParts";
import EntryDialog from "../components/EntryDialog";
import { EndDowntimeDialog } from "../components/OutwardParts";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const idOf = (x) => (x ? x._id ?? x.id ?? x : "");
const EMPTY = { machineId: "", reasonId: "", from: "", to: "", operatorId: "", shiftId: "", opcId: "", note: "" };
const minutesOf = (from, to) => {
  if (!from || !to) return null;
  const m = Math.round((new Date(to) - new Date(from)) / 60000);
  return Number.isFinite(m) && m > 0 ? m : null;
};
const hm = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`);
const when = (local) => (local ? local.replace("T", " ") : "");
/** The last move of its history into `status` (who, when, why) */
const movedTo = (trail, status) => [...(trail?.history ?? [])].reverse().find((h) => (h.changes ?? []).some((c) => c.field === "status" && c.to === status));
const byLine = (h) => (h ? `${h.at ? ` ${formatDate(h.at)}` : ""}${h.by ? ` by ${h.by}` : ""}` : "");

/**
 * A Downtime Entry (backend/docs/manufacturing-erp-flow.md F9; ERPNext: the Downtime Entry form): a machine stopped
 * from–to and why. New (/downtime/new, ?opcId= from an Operation Card) or one entered: down while the machine is still
 * down, ended once it has its end; changed until it is cancelled. Owner 2026-11-17, as Work Orders: View (its plain
 * address) reads only, with Edit; Edit (/downtime/edit/:id) has its next step on top (End now while it is down, else
 * Save) and Cancel in Status ▾. Its own steps on top: Down → Ended (Cancelled in red)
 */
export default function DowntimeEntryDoc() {
  const { id } = useParams();
  const isNew = id === "new";
  const editing = useEditing();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const mayEnter = hasPermission("jobcardgenerate_update");
  const { doc, error: failed, reload } = useFlowDoc(isNew ? null : `/downtime-entries/${id}`);
  const { trail } = useDocTrail(isNew ? null : id);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [v, setV] = useState(EMPTY);
  const [cancelling, setCancelling] = useState(false);
  // A job running on the machine (owner 2026-12-03): completed here first (what it did before the breakdown), then the entry
  const [completingCard, setCompletingCard] = useState(null);
  const [formRead, setFormRead] = useState(0);
  const [stopping, setStopping] = useState(false);
  const plantId = isNew ? "" : doc?.plantId;
  // The form's choices are read only to enter or change it
  const entering = mayEnter && (isNew || editing);

  // What the form offers (at the entry's plant)
  useEffect(() => {
    if (!entering || (!isNew && !plantId)) return undefined;
    let live = true;
    apiClient.get(`/downtime-entries/form${plantId ? `?plantId=${plantId}` : ""}`).then((res) => live && setForm(res.data ?? { none: true })).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [entering, isNew, plantId, formRead]);
  // The fields: an entry's own, or a new one's (now, and the Operation Card it came from)
  useEffect(() => {
    if (isNew && form && !form.failed && !form.none && formRead === 0) {
      const opc = (form.operationCards ?? []).find((o) => idOf(o) === params.get("opcId"));
      setV({ ...EMPTY, from: form.now, opcId: opc ? idOf(opc) : "", machineId: opc?.machineId ? idOf(opc.machineId) : "" });
    }
  }, [isNew, form, params, formRead]);
  useEffect(() => {
    if (doc) setV({ machineId: idOf(doc.machineId), reasonId: idOf(doc.reasonId), from: doc.from, to: doc.to ?? "", operatorId: idOf(doc.operatorId), shiftId: idOf(doc.shiftId), opcId: idOf(doc.opcId), note: doc.note ?? "" });
  }, [doc]);

  const cards = (form?.operationCards ?? []).filter((o) => !v.machineId || !o.machineId || idOf(o.machineId) === v.machineId);
  // The card running on the machine chosen: a breakdown (no end yet) is entered once it is completed
  const running = isNew && !v.to ? (form?.running ?? []).find((r) => idOf(r.machineId) === v.machineId) : null;
  // The card running on the machine chosen is its Operation Card (owner 2026-12-03)
  useEffect(() => {
    if (!isNew || !v.machineId) return;
    const on = (form?.running ?? []).find((r) => idOf(r.machineId) === v.machineId);
    if (on && v.opcId !== idOf(on.opcId)) setV((x) => ({ ...x, opcId: idOf(on.opcId) }));
  }, [isNew, v.machineId, form]); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) return <DocNotFound name="Downtime Entry" backTo="/admin/manufacturing/downtime" backLabel="Back to Downtime Entries" error={failed} onRetry={reload} />;
  if (!isNew && !doc) return <DocLoading name="Downtime Entry" />;

  const status = isNew ? "new" : doc.status;
  const editable = entering && status !== "cancelled";
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const minutes = minutesOf(v.from, v.to);
  const missing = !form ? "The form is still being read" : form.failed || form.none ? "The form could not be read" : !v.machineId ? "Choose the machine"
    : running ? `${running.number} (${running.jobNumber}) is ${running.state === "paused" ? "paused" : "running"} on this machine: complete it first (Complete it now)` : !v.reasonId ? "Choose why it stopped" : !v.from ? "Give when it stopped"
      : v.to && !minutes ? "To is not after From" : "";
  const body = { ...v, to: v.to || null, operatorId: v.operatorId || null, shiftId: v.shiftId || null, opcId: v.opcId || null, note: v.note.trim() || null };
  const save = async () => {
    // Never a silent grey button (owner 2026-11-17): pressed while something is missing, it says what
    if (missing) { showError("Not saved", missing); return; }
    if (isNew) {
      const made = await act(() => apiClient.post("/downtime-entries", { ...body, to: null, plantId: form.plantId }), { title: "Downtime started", message: "Stop it when the machine is ready again" }, "Not started");
      const newId = made?.data?._id ?? made?._id;
      // On to its Edit: its next step (End now) is there
      if (newId) navigate(`/admin/manufacturing/downtime/edit/${newId}`, { replace: true });
    } else {
      await act(() => apiClient.post(`/downtime-entries/${id}`, body), "Saved", "Not saved");
    }
  };
  const openComplete = async () => {
    try {
      const res = await apiClient.get(`/operation-cards/${idOf(running.opcId)}`);
      setCompletingCard(res.data);
    } catch (e) { showError("Not opened", e?.message || "Please try again"); }
  };
  const completeRunning = async (entry) => {
    const opcId = idOf(completingCard);
    const done = await act(() => apiClient.post(`/operation-cards/${opcId}/complete`, entry), { title: "Entry saved", message: `${completingCard.number}: what it did before the breakdown is entered` }, "Not saved");
    if (done) {
      setCompletingCard(null);
      setV((x) => ({ ...x, opcId }));
      setFormRead((k) => k + 1);
    }
  };
  // Stop downtime (owner 2026-12-03): the machine ready again, now or at the time typed
  const stopIt = async (to) => {
    if (await act(() => apiClient.post(`/downtime-entries/${id}/end`, { to }), { title: "Downtime stopped", message: `${doc.machineName} runs again` }, "Not stopped")) setStopping(false);
  };
  const cancel = async (why) => {
    await act(() => apiClient.post(`/downtime-entries/${id}/cancel`, { reason: why }), `${doc.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };

  const primary = !isNew && status === "running" && mayEnter ? { label: "Stop downtime", onClick: () => setStopping(true), isLoading: busy }
    : !editable ? undefined
      : { label: isNew ? "Start downtime" : "Save", onClick: save, isLoading: busy };
  const statusMenu = editable && !isNew ? [
    // Its other fields changed while the machine is still down (its next step stays Stop downtime)
    { label: "Save changes", hidden: status !== "running", onClick: save },
    { label: "Cancel…", danger: true, onClick: () => setCancelling(true) },
  ] : [];
  const headline = isNew ? null
    : status === "running" ? { color: "orange", text: `${doc.machineName} is down since ${doc.from.replace("T", " ")}: ${hm(doc.minutes)} so far. Stop downtime when it is ready again.` }
      : status === "ended" ? { color: "green", text: `${doc.machineName} was down ${hm(doc.minutes)}: ${doc.reason}.` }
        : { color: "red", text: "Cancelled: it counts in no downtime." };

  // Its own steps (owner 2026-11-17): Down, then Ended; a cancelled one Down, then Cancelled in red
  const cancelled = status === "cancelled";
  const steps = [
    { step: 1, label: "Machine down", status: "running" },
    cancelled ? { step: 2, label: "Cancelled", status: "cancelled" } : { step: 2, label: "Ended", status: "ended" },
  ];
  const ended = movedTo(trail, "ended");
  const gone = movedTo(trail, "cancelled");
  const stepInfo = isNew ? {} : {
    1: (
      <Box data-testid="dte-step-down">
        <Text fontSize="sm" color="fg.muted">{`${doc.machineName} stopped ${when(doc.from)}: ${doc.reason}.`}</Text>
        <Text fontSize="sm" color="fg.muted" mt={1}>{`Entered${doc.at ? ` ${formatDate(doc.at)}` : ""} by ${doc.by || "System"}.`}</Text>
      </Box>
    ),
    2: cancelled ? (
      <Box data-testid="dte-step-cancelled">
        <Text fontSize="sm" color="fg.muted">{`Cancelled${byLine(gone)}${gone?.reason ? `: ${gone.reason}` : ""}. It counts in no downtime.`}</Text>
      </Box>
    ) : (
      <Box data-testid="dte-step-ended">
        <Text fontSize="sm" color="fg.muted">{`Ran again ${when(doc.to)}: down ${hm(doc.minutes)}.`}</Text>
        {ended && <Text fontSize="sm" color="fg.muted" mt={1}>{`Ended${byLine(ended)}.`}</Text>}
      </Box>
    ),
  };
  const linkTo = (to, text) => <Link as={RouterLink} to={to} color="fg.link">{text}</Link>;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${isNew ? "New Downtime Entry" : doc.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={isNew ? "New Downtime Entry" : doc.number}
        indicator={!isNew && <span data-testid="dte-status"><IndicatorPill type="downtime" doc={doc} /></span>}
        subtitle={isNew ? "A machine stopped: when, and why" : `${doc.machineName} · ${doc.reason}`}
        primary={primary}
        secondary={!isNew && !editing && mayEnter && !cancelled ? [{ label: "Edit", onClick: () => navigate(`/admin/manufacturing/downtime/edit/${id}`) }] : []}
        menus={statusMenu.length ? [{ label: "Status", items: statusMenu }] : []}
        busy={busy}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
      <Box flex="1" minW={0} maxW="1200px">
        {!isNew && (
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <DocSteps steps={steps} current={status === "running" ? 1 : 2} info={stepInfo} testId="dte-steps" stopped={cancelled} />
            {headline && <Box mt={4}><ErpHeadline color={headline.color} testId="dte-headline">{headline.text}</ErpHeadline></Box>}
          </ErpCard>
        )}
        <ErpCard testId="dte-form">
          {isNew && !editable ? <Text px={5} py={4} fontSize="sm" color="fg.subtle">You may not enter downtime.</Text> : !editable ? (
            <ErpSection title="Downtime">
              <ErpFields columns={[
                [
                  { label: "Workstation", value: doc.machineName },
                  { label: "Stop reason", value: doc.reason },
                  { label: "From", value: when(doc.from) },
                  { label: "To", value: doc.to ? when(doc.to) : "Still down" },
                  { label: "Downtime", value: <span data-testid="dte-minutes">{`${formatNumber(doc.minutes)} min (${hm(doc.minutes)})${status === "running" ? " so far" : ""}`}</span> },
                ],
                [
                  { label: "Operation Card", value: doc.opcId ? linkTo(`/admin/manufacturing/operation-cards/${idOf(doc.opcId)}`, doc.opcNumber) : null },
                  { label: "Work Order", value: doc.jobId ? linkTo(`/admin/manufacturing/jobs/${idOf(doc.jobId)}`, doc.jobNumber) : null },
                  { label: "Operator", value: doc.operatorName },
                  { label: "Shift", value: doc.shiftName },
                ],
              ]} />
            </ErpSection>
          ) : (
            <>
              {form?.failed && <LoadProblem what="the form" px={5} py={4} />}
              {form?.none && <Text px={5} py={4} fontSize="sm" color="fg.subtle">You may enter downtime at no plant.</Text>}
              <ErpSection title={isNew ? "Start downtime" : "Downtime"}>
                <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} columnGap={8} rowGap={4}>
                  <FormControl isRequired><FormLabel {...label}>Workstation</FormLabel>
                    <Select {...field} placeholder="Choose" value={v.machineId} onChange={set("machineId")} aria-label="Workstation">
                      {(form?.machines ?? []).map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
                      {!isNew && !(form?.machines ?? []).some((m) => idOf(m) === v.machineId) && v.machineId && <option value={v.machineId}>{doc.machineName}</option>}
                    </Select></FormControl>
                  <FormControl><FormLabel {...label}>Operation Card running on it</FormLabel>
                    <Select {...field} placeholder="—" value={v.opcId} onChange={set("opcId")} aria-label="Operation Card">
                      {cards.map((o) => <option key={idOf(o)} value={idOf(o)}>{`${o.number} · ${o.jobNumber} · ${o.operation.replace(/_/g, " ")}`}</option>)}
                      {!isNew && v.opcId && !cards.some((o) => idOf(o) === v.opcId) && <option value={v.opcId}>{doc.opcNumber}</option>}
                    </Select></FormControl>
                  {running && (
                    <Box gridColumn={{ md: "1 / -1" }} p={3} borderRadius="md" border="1px solid" borderColor="red.200" bg="red.50" data-testid="dte-running">
                      <Text fontSize="sm" color="red.700" fontWeight="600">{`${running.number} (${running.jobNumber}) is ${running.state === "paused" ? "paused on this machine with its work not entered" : "running on this machine"}`}</Text>
                      <Text fontSize="xs" color="red.700" mt={0.5}>Complete it first: enter what it did before the breakdown (Partially complete). Then start this downtime.</Text>
                      <Button mt={2} size="sm" colorScheme="red" onClick={openComplete} isDisabled={busy} data-testid="dte-complete-now">Complete it now</Button>
                    </Box>
                  )}
                  <FormControl><FormLabel {...label}>Operator</FormLabel>
                    <Select {...field} placeholder="—" value={v.operatorId} onChange={set("operatorId")} aria-label="Operator">
                      {(form?.people ?? []).map((p) => <option key={idOf(p)} value={idOf(p)}>{p.name}</option>)}
                    </Select></FormControl>
                  <FormControl><FormLabel {...label}>Shift</FormLabel>
                    <Select {...field} placeholder="—" value={v.shiftId} onChange={set("shiftId")} aria-label="Shift">
                      {(form?.shifts ?? []).map((s) => <option key={idOf(s)} value={idOf(s)}>{s.name}</option>)}
                    </Select></FormControl>
                  <FormControl isRequired><FormLabel {...label}>Stop reason</FormLabel>
                    <Select {...field} placeholder={form?.reasons?.length === 0 ? "No downtime reasons set up" : "Choose"} value={v.reasonId} onChange={set("reasonId")} aria-label="Stop reason">
                      {(form?.reasons ?? []).map((r) => <option key={idOf(r)} value={idOf(r)}>{r.label}</option>)}
                      {!isNew && !(form?.reasons ?? []).some((r) => idOf(r) === v.reasonId) && v.reasonId && <option value={v.reasonId}>{doc.reason}</option>}
                    </Select></FormControl>
                  <FormControl isRequired>
                    <HStack justify="space-between"><FormLabel {...label}>{isNew ? "Down from" : "From"}</FormLabel>
                      {isNew && <Button size="xs" variant="link" colorScheme="blue" mb={1} onClick={() => setV((x) => ({ ...x, from: form?.now ?? x.from }))}>Now</Button>}</HStack>
                    <Input type="datetime-local" {...field} value={v.from} onChange={set("from")} aria-label="From" /></FormControl>
                  {/* An ended entry corrected: its To too (a running one is stopped with Stop downtime) */}
                  {!isNew && status === "ended" && (
                    <FormControl><FormLabel {...label}>To</FormLabel>
                      <Input type="datetime-local" {...field} value={v.to} onChange={set("to")} aria-label="To" /></FormControl>
                  )}
                </Grid>
                {form && !form.failed && !form.none && (form.reasons ?? []).length === 0 && <Text mt={3} fontSize="xs" color="indicator.orange.fg">No downtime reasons yet: add them under Master → Reasons (kind Downtime).</Text>}
                {missing && form && <Text mt={3} fontSize="xs" color="fg.subtle" data-testid="dte-missing">{missing}</Text>}
              </ErpSection>
            </>
          )}
        </ErpCard>
        {!isNew && <ErpCard mt={4}><DocTimeline docId={id} testId="dte-activity" /></ErpCard>}
      </Box>
        {/* What it is linked to, on the right (the ERPNext look): its operation card and its work order */}
        {!isNew && (
          <ErpSidebar side="right" testId="dte-connections" groups={[
            { label: "Operation Card", empty: "None named", items: doc.opcId ? [{ key: idOf(doc.opcId), label: doc.opcNumber, to: `/admin/manufacturing/operation-cards/${idOf(doc.opcId)}` }] : [] },
            { label: "Work Order", items: doc.jobId ? [{ key: idOf(doc.jobId), label: doc.jobNumber, to: `/admin/manufacturing/jobs/${idOf(doc.jobId)}` }] : [] },
          ]} />
        )}
      </Flex>
      {stopping && doc && <EndDowntimeDialog down={{ number: doc.number, from: doc.fromAt ?? doc.from, reason: doc.reason }} machineName={doc.machineName} busy={busy} onClose={() => setStopping(false)} onEnd={stopIt} />}
      {completingCard && <EntryDialog isOpen onClose={() => setCompletingCard(null)} card={completingCard} onSave={completeRunning} busy={busy} title={`Complete: ${completingCard.number} · ${completingCard.label}`} fromTimer />}
      {!isNew && (
        <ReasonDialog isOpen={cancelling} title={`Cancel ${doc.number}?`} prompt="It counts in no downtime. Its history is kept."
          placeholder="Why (e.g. entered on the wrong machine)" confirmLabel="Cancel entry" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
      )}
    </Box>
  );
}
