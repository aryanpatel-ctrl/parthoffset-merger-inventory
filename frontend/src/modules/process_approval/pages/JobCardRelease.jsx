import { useCallback, useEffect, useState } from "react";
import { Box, Button, HStack, Select, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateForDisplay as formatDate, getTodayForInput } from "../../../utils/dateHelpers";
import DayInput from "../../manufacturing/components/DayInput";

const MARK = { ok: { sign: "✓", color: "green.600" }, warn: { sign: "!", color: "orange.600" }, block: { sign: "✕", color: "red.600" } };
const AFTER_RELEASE = ["released", "in_production", "produced", "complete"];
const PLANNED = ["released", "in_production"];
const words = (status) => String(status || "").replace(/_/g, " ");
const sideWords = (op) => [op.side, op.passNo > 1 || op.pass > 1 ? `pass ${op.passNo || op.pass}` : ""].filter(Boolean).join(", ");
const minutes = (op) => [op.setupMinutes, op.runMinutes].every((m) => m === null || m === undefined) ? "-" : `${Math.round((Number(op.setupMinutes) || 0) + (Number(op.runMinutes) || 0))} min`;

/**
 * A Job Card's release to the floor (manufacturing M1c): what stands in the way, Release, and the job's steps once it is
 * released, each planned on its machine, day and shift, in the order it runs (M1d). A card on the classic flow shows
 * nothing: the server says it is not released. The server judges everything.
 */
export default function JobCardRelease({ jobCardId, onChanged, isReadOnly }) {
  const [check, setCheck] = useState(null);
  const [steps, setSteps] = useState([]);
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [options, setOptions] = useState({ machines: [], shifts: [] });
  const [warnings, setWarnings] = useState([]);
  const [history, setHistory] = useState([]);
  // The plan's version as this screen holds it: a change from an older copy is refused
  const [version, setVersion] = useState(null);
  // A machine chosen for a step, waiting for its reason
  const [moving, setMoving] = useState(null);
  const { hasPermission } = usePermission();

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(`/job-card-generate/${jobCardId}/ready-check`);
      setCheck(res?.data ?? null);
      if (AFTER_RELEASE.includes(res?.data?.status)) setSteps((await apiClient.get(`/job-card-generate/${jobCardId}/operations`))?.data ?? []);
      else setSteps([]);
      if (PLANNED.includes(res?.data?.status)) {
        const plan = (await apiClient.get(`/job-card-generate/${jobCardId}/plan-options`))?.data;
        setOptions(plan ?? { machines: [], shifts: [] });
        setWarnings(plan?.warnings ?? []);
        setHistory(plan?.history ?? []);
        setVersion(plan?.__v ?? null);
      } else setWarnings([]);
    } catch { setCheck(null); }
  }, [jobCardId]);

  useEffect(() => { if (jobCardId) load(); }, [jobCardId, load]);

  const act = async (action) => {
    setBusy(true);
    setError(null);
    try {
      await apiClient.post(`/job-card-generate/${jobCardId}/${action}`, { reason });
      setReason("");
      setAsking(false);
      await load();
      onChanged?.();
    } catch (err) {
      setError(err?.message || "That could not be done");
    } finally {
      setBusy(false);
    }
  };

  const planned = async (work) => {
    setBusy(true);
    setError(null);
    try {
      const res = await work();
      setSteps(res?.data?.steps ?? []);
      setWarnings(res?.data?.warnings ?? []);
      setHistory(res?.data?.history ?? []);
      setVersion(res?.data?.__v ?? null);
      setMoving(null);
    } catch (err) {
      setError(err?.message || "That could not be done");
    } finally {
      setBusy(false);
    }
  };
  const change = (op, body) => planned(() => apiClient.patch(`/job-card-generate/${jobCardId}/operations/${op._id}`, { ...body, __v: version }));
  const shiftStep = (index, by) => {
    const ids = steps.map((s) => s._id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    planned(() => apiClient.post(`/job-card-generate/${jobCardId}/operations/order`, { order: ids, __v: version }));
  };
  const machinesFor = (op) => options.machines.filter((m) => m._id === op.machineId
    || (m.status === 1 && m.operationKinds.includes(op.operation) && (!m.outside || op.mayRunOutside)));

  // A cancelled card has nothing to release, and a revoked one comes back open
  if (!check || check.status === "cancelled") return null;
  const released = AFTER_RELEASE.includes(check.status);
  const rows = released ? steps : check.operations ?? [];
  const canRelease = check.status === "open" && !check.blocks?.length;
  const needsReason = canRelease && check.warnings?.length > 0;
  const canChange = !isReadOnly && hasPermission("jobcardgenerate_update");
  const planning = PLANNED.includes(check.status) && canChange;
  const editable = (op) => planning && op.status === "planned";

  return (
    <Box w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} my={4} data-testid="job-card-release">
      <HStack justify="space-between" flexWrap="wrap" spacing={3}>
        <Text fontSize="sm" fontWeight="600">Release to the floor</Text>
        <Text fontSize="xs" color="gray.600" textTransform="capitalize" data-testid="job-card-flow-status">{words(check.status)}</Text>
      </HStack>

      {!released && (check.items ?? []).map((item) => (
        <HStack key={item.key} spacing={2} mt={1} align="flex-start" data-testid={`ready-${item.state}`}>
          <Text fontSize="xs" fontWeight="700" color={MARK[item.state].color} w="12px">{MARK[item.state].sign}</Text>
          <Text fontSize="xs" fontWeight="500" minW="170px">{item.label}</Text>
          <Text fontSize="xs" color="gray.600">{item.detail}</Text>
        </HStack>
      ))}

      {rows.length > 0 && (
        <Box overflowX="auto" mt={3}>
          <Text fontSize="xs" color="gray.600" mb={1}>{released ? "Job steps" : "Job steps it would run"}</Text>
          <Table size="sm" data-testid="job-steps">
            <Thead>
              <Tr>
                <Th px={2}>#</Th><Th px={2}>Step</Th><Th px={2}>Side</Th><Th px={2}>Machine</Th>
                <Th px={2} isNumeric>In</Th><Th px={2} isNumeric>Allowed waste</Th><Th px={2} isNumeric>Out</Th><Th px={2} isNumeric>Time</Th>
                {released && <><Th px={2}>Day</Th><Th px={2}>Shift</Th></>}
                {planning && <Th px={2}>Order</Th>}
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((op, index) => (
                <Tr key={op.id || `${op.seq}-${index}`}>
                  <Td px={2} fontSize="xs">{op.liveSeq ?? op.seq}</Td>
                  <Td px={2} fontSize="xs">
                    {op.label}
                    {op.sobNumber && <Text fontSize="10px" color="gray.600">{op.sobNumber}</Text>}
                  </Td>
                  <Td px={2} fontSize="xs" textTransform="capitalize">{sideWords(op) || "-"}</Td>
                  <Td px={2} fontSize="xs">
                    {editable(op) ? (
                      <Select
                        size="xs" minW="150px" aria-label={`Machine for step ${op.liveSeq}`} isDisabled={busy}
                        value={moving?.op._id === op._id ? moving.machineId : op.machineId}
                        onChange={(e) => (e.target.value === op.machineId ? setMoving(null) : setMoving({ op, machineId: e.target.value, reason: "" }))}
                      >
                        {machinesFor(op).map((m) => <option key={m._id} value={m._id}>{m.name}{m.outside ? " (outside)" : ""}</option>)}
                      </Select>
                    ) : op.machineName || (op.outside ? "Outside" : "-")}
                    {op.baselineMachineId && op.baselineMachineId !== op.machineId && <Text fontSize="10px" color="orange.600">changed after release</Text>}
                  </Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.plannedIn).toLocaleString("en-IN")} {op.unitIn}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.allowance).toLocaleString("en-IN")}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.plannedOut).toLocaleString("en-IN")} {op.unitOut}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{minutes(op)}</Td>
                  {released && (
                    <>
                      <Td px={2} fontSize="xs">
                        {editable(op) ? (
                          <DayInput label={`Day for step ${op.liveSeq}`} min={getTodayForInput()} isDisabled={busy} value={op.plannedDay} onCommit={(plannedDay) => change(op, { plannedDay })} />
                        ) : op.plannedDay ?? "-"}
                      </Td>
                      <Td px={2} fontSize="xs">
                        {editable(op) ? (
                          <Select
                            size="xs" minW="100px" aria-label={`Shift for step ${op.liveSeq}`} placeholder="Any" isDisabled={busy || !op.plannedDay}
                            value={op.plannedShiftId ?? ""} onChange={(e) => change(op, { plannedShiftId: e.target.value || null })}
                          >
                            {op.plannedShiftId && !options.shifts.some((s) => s._id === op.plannedShiftId) && <option value={op.plannedShiftId}>{op.shiftName}</option>}
                            {options.shifts.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
                          </Select>
                        ) : op.shiftName ?? "-"}
                      </Td>
                    </>
                  )}
                  {planning && (
                    <Td px={2} whiteSpace="nowrap">
                      <Button size="xs" variant="ghost" aria-label={`Move step ${op.liveSeq} up`} isDisabled={busy || index === 0 || !editable(op)} onClick={() => shiftStep(index, -1)}>↑</Button>
                      <Button size="xs" variant="ghost" aria-label={`Move step ${op.liveSeq} down`} isDisabled={busy || index === rows.length - 1 || !editable(op)} onClick={() => shiftStep(index, 1)}>↓</Button>
                    </Td>
                  )}
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}

      {moving && (
        <Box mt={2} data-testid="machine-reason">
          <Text fontSize="xs" mb={1}>Why move {moving.op.label} to {options.machines.find((m) => m._id === moving.machineId)?.name}? Its time follows the new machine; its quantities stay.</Text>
          <Textarea size="sm" rows={2} aria-label="Why the machine changes" value={moving.reason} onChange={(e) => setMoving({ ...moving, reason: e.target.value })} />
          <HStack mt={1} spacing={2}>
            <Button size="xs" colorScheme="blue" isLoading={busy} onClick={() => change(moving.op, { machineId: moving.machineId, reason: moving.reason })}>Move it</Button>
            <Button size="xs" variant="ghost" onClick={() => setMoving(null)}>Keep it where it is</Button>
          </HStack>
        </Box>
      )}

      {warnings.map((w) => <Text key={w} fontSize="xs" color="orange.600" mt={1} data-testid="plan-warning">{w}</Text>)}
      {error && <Text fontSize="xs" color="red.600" mt={2} data-testid="release-error">{error}</Text>}

      {canChange && (needsReason || asking) && (
        <Textarea
          mt={2} size="sm" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason"
          placeholder={asking ? "Why is it coming back from the floor? Its planned days and step changes go with it." : "Why release it with these warnings?"}
        />
      )}

      {history.length > 0 && (
        <Box as="details" mt={2} data-testid="plan-history">
          <Box as="summary" fontSize="xs" color="gray.600" cursor="pointer">History of this job's plan</Box>
          {history.map((h) => (
            <Box key={`${h.at}-${h.changes[0]?.field}`} mt={1}>
              <Text fontSize="xs" color="gray.600">{formatDate(h.at)} {new Date(h.at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}, {h.by || "System"}</Text>
              {h.changes.map((c) => <Text key={c.field} fontSize="xs">{c.field === "status" ? "Status" : c.field}: {Array.isArray(c.from) ? c.from.join(", ") : words(c.from) || "none"} → {Array.isArray(c.to) ? c.to.join(", ") : words(c.to) || "none"}</Text>)}
              {h.reason && <Text fontSize="xs" color="gray.600">Reason: {h.reason}</Text>}
            </Box>
          ))}
        </Box>
      )}

      <HStack mt={2} spacing={2}>
        {canChange && check.status === "open" && (
          <Button size="xs" colorScheme="blue" isDisabled={!canRelease} isLoading={busy} onClick={() => act("release")}>Release to the floor</Button>
        )}
        {canChange && check.status === "released" && !asking && <Button size="xs" variant="outline" onClick={() => setAsking(true)}>Unrelease</Button>}
        {canChange && check.status === "released" && asking && (
          <>
            <Button size="xs" colorScheme="red" isLoading={busy} onClick={() => act("unrelease")}>Unrelease now</Button>
            <Button size="xs" variant="ghost" onClick={() => { setAsking(false); setReason(""); }}>Keep it released</Button>
          </>
        )}
      </HStack>
    </Box>
  );
}
