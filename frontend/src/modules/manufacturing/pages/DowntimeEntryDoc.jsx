import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, FormControl, FormLabel, Grid, Input, Select, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatNumber, timeAgo } from "../../../shared/doc/format.js";
import DocTimeline from "../../../shared/doc/DocTimeline";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";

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

/**
 * A Downtime Entry (backend/docs/manufacturing-erp-flow.md F9; ERPNext: the Downtime Entry form): a machine stopped
 * from–to and why, as a supervisor types it at a desk. New (/downtime/new, ?opcId= from an Operation Card) or one entered:
 * running while the machine is still down (End now), ended once it has its end; edited until it is cancelled
 */
export default function DowntimeEntryDoc() {
  const { id } = useParams();
  const isNew = id === "new";
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayEnter = hasPermission("jobcardgenerate_update");
  const { doc, error: failed, reload } = useFlowDoc(isNew ? null : `/downtime-entries/${id}`);
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [v, setV] = useState(EMPTY);
  const [cancelling, setCancelling] = useState(false);
  const plantId = isNew ? "" : doc?.plantId;

  // What the form offers (at the entry's plant)
  useEffect(() => {
    if (!isNew && !plantId) return undefined;
    let live = true;
    apiClient.get(`/downtime-entries/form${plantId ? `?plantId=${plantId}` : ""}`).then((res) => live && setForm(res.data ?? { none: true })).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [isNew, plantId]);
  // The fields: an entry's own, or a new one's (now, and the Operation Card it came from)
  useEffect(() => {
    if (isNew && form && !form.failed && !form.none) {
      const opc = (form.operationCards ?? []).find((o) => idOf(o) === params.get("opcId"));
      setV({ ...EMPTY, from: form.now, opcId: opc ? idOf(opc) : "", machineId: opc?.machineId ? idOf(opc.machineId) : "" });
    }
  }, [isNew, form, params]);
  useEffect(() => {
    if (doc) setV({ machineId: idOf(doc.machineId), reasonId: idOf(doc.reasonId), from: doc.from, to: doc.to ?? "", operatorId: idOf(doc.operatorId), shiftId: idOf(doc.shiftId), opcId: idOf(doc.opcId), note: doc.note ?? "" });
  }, [doc]);

  const reason = useMemo(() => (form?.reasons ?? []).find((r) => idOf(r) === v.reasonId), [form, v.reasonId]);
  const cards = (form?.operationCards ?? []).filter((o) => !v.machineId || !o.machineId || idOf(o.machineId) === v.machineId);

  if (failed) return <DocNotFound name="Downtime Entry" backTo="/admin/manufacturing/downtime" backLabel="Back to Downtime Entries" error={failed} onRetry={reload} />;
  if (!isNew && !doc) return <DocLoading name="Downtime Entry" />;

  const status = isNew ? "new" : doc.status;
  const editable = mayEnter && status !== "cancelled";
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const minutes = minutesOf(v.from, v.to);
  const missing = !v.machineId ? "Choose the machine" : !v.reasonId ? "Choose why it stopped" : !v.from ? "Give when it stopped" : reason?.needsNote && !v.note.trim() ? `"${reason.label}" needs a note` : v.to && !minutes ? "To is not after From" : "";
  const body = { ...v, to: v.to || null, operatorId: v.operatorId || null, shiftId: v.shiftId || null, opcId: v.opcId || null, note: v.note.trim() || null };
  const save = async () => {
    if (isNew) {
      const made = await act(() => apiClient.post("/downtime-entries", { ...body, plantId: form.plantId }), "Downtime saved", "Not saved");
      const newId = made?.data?._id ?? made?._id;
      if (newId) navigate(`/admin/manufacturing/downtime/${newId}`, { replace: true });
    } else {
      await act(() => apiClient.post(`/downtime-entries/${id}`, body), "Saved", "Not saved");
    }
  };
  const endNow = () => act(() => apiClient.post(`/downtime-entries/${id}/end`, {}), "The machine runs again", "Not ended");
  const cancel = async (why) => {
    await act(() => apiClient.post(`/downtime-entries/${id}/cancel`, { reason: why }), `${doc.number} is cancelled`, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };

  const primary = !editable ? undefined
    : status === "running" && !v.to ? { label: "End now", onClick: endNow, isLoading: busy }
      : { label: "Save", onClick: save, isLoading: busy, isDisabled: !!missing || !form || form.failed };
  const shownMinutes = isNew || status === "running" ? minutes : doc.minutes;
  const headline = isNew ? null
    : status === "running" ? { color: "orange", text: `${doc.machineName} is down since ${doc.from.replace("T", " ")}: ${hm(doc.minutes)} so far. End it when it runs again.` }
      : status === "ended" ? { color: "green", text: `${doc.machineName} was down ${hm(doc.minutes)}: ${doc.reason}.` }
        : { color: "red", text: "Cancelled: it counts in no downtime." };

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${isNew ? "New Downtime Entry" : doc.number} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={isNew ? "New Downtime Entry" : doc.number}
        indicator={!isNew && <span data-testid="dte-status"><IndicatorPill type="downtime" doc={doc} /></span>}
        subtitle={isNew ? "A machine stopped: when, and why" : `${doc.machineName} · ${doc.reason}`}
        primary={primary}
        menus={isNew ? [] : [{ label: "Status", items: [
          { label: "Save", hidden: !editable || !(status === "running" && !v.to), onClick: save },
          { label: "Cancel…", danger: true, hidden: !editable, onClick: () => setCancelling(true) },
        ] }]}
        more={[{ label: "Downtime Entries", onClick: () => navigate("/admin/manufacturing/downtime") }, { label: "Downtime Analysis", onClick: () => navigate("/admin/manufacturing/downtime-analysis") }]}
        busy={busy}
      />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <ErpSidebar side="right" testId="dte-sidebar" groups={[
          { label: "Workstation", items: doc?.machineId ? [{ label: doc.machineName, sub: "Its machine screen", to: `/admin/manufacturing/machines/${idOf(doc.machineId)}` }] : [] },
          { label: "Stopped", items: doc?.opcId ? [{ label: doc.opcNumber, sub: "Operation Card", to: `/admin/manufacturing/operation-cards/${idOf(doc.opcId)}` }] : [], empty: isNew ? undefined : "No Operation Card" },
          { label: "Job", items: doc?.jobId ? [{ label: doc.jobNumber, sub: "Production Job", to: `/admin/manufacturing/jobs/${idOf(doc.jobId)}` }] : [] },
          { label: "Related", items: [{ label: "Downtime Analysis", to: "/admin/manufacturing/downtime-analysis" }, { label: "Downtime Entries", to: "/admin/manufacturing/downtime" }] },
        ]} meta={isNew ? [] : [{ key: "by", text: `Entered by ${doc.by || "System"}${doc.at ? ` · ${timeAgo(doc.at)}` : ""}` }]} />
        <ErpCard flex="1" minW={0} w="100%" testId="dte-form">
          {headline && <Box px={{ base: 3, md: 5 }} pt={4}><ErpHeadline color={headline.color} testId="dte-headline">{headline.text}</ErpHeadline></Box>}
          {form?.failed && <LoadProblem what="the form" px={5} py={4} />}
          {form?.none && <Text px={5} py={4} fontSize="sm" color="fg.subtle">You may enter downtime at no plant.</Text>}
          <ErpSection title="Downtime">
            <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} columnGap={8} rowGap={4}>
              <FormControl isRequired><FormLabel {...label}>Workstation</FormLabel>
                <Select {...field} placeholder="Choose" value={v.machineId} onChange={set("machineId")} isDisabled={!editable} aria-label="Workstation">
                  {(form?.machines ?? []).map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
                  {!isNew && !(form?.machines ?? []).some((m) => idOf(m) === v.machineId) && v.machineId && <option value={v.machineId}>{doc.machineName}</option>}
                </Select></FormControl>
              <FormControl><FormLabel {...label}>Operator</FormLabel>
                <Select {...field} placeholder="—" value={v.operatorId} onChange={set("operatorId")} isDisabled={!editable} aria-label="Operator">
                  {(form?.people ?? []).map((p) => <option key={idOf(p)} value={idOf(p)}>{p.name}</option>)}
                </Select></FormControl>
              <FormControl isRequired><FormLabel {...label}>From</FormLabel>
                <Input type="datetime-local" {...field} value={v.from} onChange={set("from")} isDisabled={!editable} aria-label="From" /></FormControl>
              <FormControl><FormLabel {...label}>To (empty: still down)</FormLabel>
                <Input type="datetime-local" {...field} value={v.to} onChange={set("to")} isDisabled={!editable} aria-label="To" /></FormControl>
              <Box><Text {...label}>Downtime</Text>
                <Text fontSize="sm" color="fg.heading" data-testid="dte-minutes">{shownMinutes ? `${formatNumber(shownMinutes)} min (${hm(shownMinutes)})${status === "running" && !v.to ? " so far" : ""}` : "—"}</Text></Box>
              <FormControl><FormLabel {...label}>Shift</FormLabel>
                <Select {...field} placeholder="—" value={v.shiftId} onChange={set("shiftId")} isDisabled={!editable} aria-label="Shift">
                  {(form?.shifts ?? []).map((s) => <option key={idOf(s)} value={idOf(s)}>{s.name}</option>)}
                </Select></FormControl>
            </Grid>
          </ErpSection>
          <ErpSection title="Reason">
            <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} columnGap={8} rowGap={4}>
              <FormControl isRequired><FormLabel {...label}>Stop reason</FormLabel>
                <Select {...field} placeholder={form?.reasons?.length === 0 ? "No downtime reasons set up" : "Choose"} value={v.reasonId} onChange={set("reasonId")} isDisabled={!editable} aria-label="Stop reason">
                  {(form?.reasons ?? []).map((r) => <option key={idOf(r)} value={idOf(r)}>{r.label}</option>)}
                  {!isNew && !(form?.reasons ?? []).some((r) => idOf(r) === v.reasonId) && v.reasonId && <option value={v.reasonId}>{doc.reason}</option>}
                </Select></FormControl>
              <FormControl><FormLabel {...label}>Operation Card</FormLabel>
                <Select {...field} placeholder="—" value={v.opcId} onChange={set("opcId")} isDisabled={!editable} aria-label="Operation Card">
                  {cards.map((o) => <option key={idOf(o)} value={idOf(o)}>{`${o.number} · ${o.jobNumber} · ${o.operation.replace(/_/g, " ")}`}</option>)}
                  {!isNew && v.opcId && !cards.some((o) => idOf(o) === v.opcId) && <option value={v.opcId}>{doc.opcNumber}</option>}
                </Select></FormControl>
              <FormControl gridColumn={{ md: "1 / -1" }} isRequired={!!reason?.needsNote}><FormLabel {...label}>Remarks</FormLabel>
                <Textarea size="sm" rows={2} bg="bg.subtle" value={v.note} onChange={set("note")} isDisabled={!editable} maxLength={1000} aria-label="Remarks" placeholder={reason?.needsNote ? "Say what happened" : ""} /></FormControl>
            </Grid>
            {form && !form.failed && !form.none && (form.reasons ?? []).length === 0 && <Text mt={3} fontSize="xs" color="indicator.orange.fg">No downtime reasons yet: add them under Master → Reasons (kind Downtime).</Text>}
            {editable && missing && <Text mt={3} fontSize="xs" color="fg.subtle" data-testid="dte-missing">{missing}</Text>}
          </ErpSection>
        </ErpCard>
        {!isNew && <ErpCard mt={4}><DocTimeline docId={id} testId="dte-activity" /></ErpCard>}
      </Flex>
      {!isNew && (
        <ReasonDialog isOpen={cancelling} title={`Cancel ${doc.number}?`} prompt="It counts in no downtime. Its history is kept."
          placeholder="Why (e.g. entered on the wrong machine)" confirmLabel="Cancel entry" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
      )}
    </Box>
  );
}
