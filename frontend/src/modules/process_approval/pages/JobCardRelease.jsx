import { useCallback, useEffect, useState } from "react";
import { Box, Button, HStack, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";

const MARK = { ok: { sign: "✓", color: "green.600" }, warn: { sign: "!", color: "orange.600" }, block: { sign: "✕", color: "red.600" } };
const AFTER_RELEASE = ["released", "in_production", "produced", "complete"];
const words = (status) => String(status || "").replace(/_/g, " ");
const sideWords = (op) => [op.side, op.passNo > 1 || op.pass > 1 ? `pass ${op.passNo || op.pass}` : ""].filter(Boolean).join(", ");
const minutes = (op) => [op.setupMinutes, op.runMinutes].every((m) => m === null || m === undefined) ? "-" : `${Math.round((Number(op.setupMinutes) || 0) + (Number(op.runMinutes) || 0))} min`;

/**
 * A Job Card's release to the floor (manufacturing M1c): what stands in the way, Release, and the job's steps once it is
 * released. A card on the classic flow shows nothing: the server says it is not released. The server judges everything.
 */
export default function JobCardRelease({ jobCardId, onChanged }) {
  const [check, setCheck] = useState(null);
  const [steps, setSteps] = useState([]);
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(`/job-card-generate/${jobCardId}/ready-check`);
      setCheck(res?.data ?? null);
      if (AFTER_RELEASE.includes(res?.data?.status)) setSteps((await apiClient.get(`/job-card-generate/${jobCardId}/operations`))?.data ?? []);
      else setSteps([]);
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

  // A cancelled card has nothing to release, and a revoked one comes back open
  if (!check || check.status === "cancelled") return null;
  const released = AFTER_RELEASE.includes(check.status);
  const rows = released ? steps : check.operations ?? [];
  const canRelease = check.status === "open" && !check.blocks?.length;
  const needsReason = canRelease && check.warnings?.length > 0;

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
              </Tr>
            </Thead>
            <Tbody>
              {rows.map((op, index) => (
                <Tr key={op.id || `${op.seq}-${index}`}>
                  <Td px={2} fontSize="xs">{op.liveSeq ?? op.seq}</Td>
                  <Td px={2} fontSize="xs">{op.label}</Td>
                  <Td px={2} fontSize="xs" textTransform="capitalize">{sideWords(op) || "-"}</Td>
                  <Td px={2} fontSize="xs">{op.machineName || (op.outside ? "Outside" : "-")}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.plannedIn).toLocaleString("en-IN")} {op.unitIn}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.allowance).toLocaleString("en-IN")}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{Number(op.plannedOut).toLocaleString("en-IN")} {op.unitOut}</Td>
                  <Td px={2} fontSize="xs" isNumeric>{minutes(op)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}

      {error && <Text fontSize="xs" color="red.600" mt={2} data-testid="release-error">{error}</Text>}

      {(needsReason || asking) && (
        <Textarea
          mt={2} size="sm" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason"
          placeholder={asking ? "Why is it coming back from the floor?" : "Why release it with these warnings?"}
        />
      )}

      <HStack mt={2} spacing={2}>
        {check.status === "open" && (
          <Button size="xs" colorScheme="blue" isDisabled={!canRelease} isLoading={busy} onClick={() => act("release")}>Release to the floor</Button>
        )}
        {check.status === "released" && !asking && <Button size="xs" variant="outline" onClick={() => setAsking(true)}>Unrelease</Button>}
        {check.status === "released" && asking && (
          <>
            <Button size="xs" colorScheme="red" isLoading={busy} onClick={() => act("unrelease")}>Unrelease now</Button>
            <Button size="xs" variant="ghost" onClick={() => { setAsking(false); setReason(""); }}>Keep it released</Button>
          </>
        )}
      </HStack>
    </Box>
  );
}
