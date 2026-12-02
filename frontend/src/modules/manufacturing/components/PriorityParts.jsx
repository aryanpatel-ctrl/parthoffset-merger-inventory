import { useEffect, useState } from "react";
import {
  Badge, Box, Button, Checkbox, Flex, Grid, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Table, Tbody, Td, Text, Textarea, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { formatDate, formatDateTime } from "../../../shared/doc/format.js";

/**
 * A Work Order's priority on the floor (owner 2026-12-02): its badge (Urgent red, High orange, Low grey; Normal shows
 * nothing unless asked) and the dialog that changes it: the level, why, whether its machines are planned again with it
 * first, and what that changes for every other job before anything moves (See what changes), then Confirm.
 *
 *   <PriorityBadge priority="urgent" />
 *   <PriorityDialog job={{ id, number, priority, status }} isOpen onClose onDone />
 */
const PRIORITY = {
  urgent: { label: "Urgent", color: "red", icon: "🔥", hint: "Before everything else on its machines" },
  high: { label: "High", color: "orange", icon: "▲", hint: "Before the normal jobs" },
  normal: { label: "Normal", color: "gray", icon: "", hint: "In delivery date order" },
  low: { label: "Low", color: "gray", icon: "▼", hint: "After the normal jobs" },
};

export function PriorityBadge({ priority, showNormal = false, size = "10px", testId }) {
  const p = PRIORITY[priority] ?? PRIORITY.normal;
  if (priority === "normal" && !showNormal) return null;
  return (
    <Badge colorScheme={p.color} variant={priority === "urgent" ? "solid" : "subtle"} fontSize={size} textTransform="none" display="inline-flex" alignItems="center" gap={1} data-testid={testId} data-priority={priority}>
      {p.icon && <span aria-hidden>{p.icon}</span>}{p.label}
    </Badge>
  );
}

const moved = (minutes) => {
  if (minutes == null) return "-";
  if (minutes === 0) return "no change";
  const sign = minutes > 0 ? "+" : "−";
  const m = Math.abs(minutes);
  const text = m >= 1440 ? `${Math.round(m / 144) / 10} d` : m >= 60 ? `${Math.round(m / 6) / 10} h` : `${m} min`;
  return `${sign}${text}`;
};

export function PriorityDialog({ job, isOpen, onClose, onDone }) {
  const { showError, showSuccess } = useCustomToast();
  const inProduction = ["not_started", "in_process"].includes(job?.status);
  const [level, setLevel] = useState(job?.priority ?? "normal");
  const [reason, setReason] = useState("");
  const [replan, setReplan] = useState(true);
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    // Opened on a normal job it is most often made urgent; else it starts at its own level
    setLevel(!job?.priority || job.priority === "normal" ? "urgent" : job.priority);
    setReason("");
    setReplan(inProduction);
    setPreview(null);
  }, [isOpen, job?.priority, inProduction]);
  // Any change asks for the effect again
  useEffect(() => { setPreview(null); }, [level, replan]);

  const body = (extra) => ({ priority: level, reason, replan: inProduction && replan, ...extra });
  const shortReason = reason.trim().length < 5;
  const see = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/production-jobs/${job.id}/priority`, body({ preview: true }));
      setPreview(res?.data ?? res);
    } catch (e) {
      showError("Can't see what changes", e?.message || "Please try again");
    } finally { setBusy(false); }
  };
  const confirm = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/production-jobs/${job.id}/priority`, body({}));
      const d = res?.data ?? res;
      showSuccess("Priority changed", `${job.number} is ${PRIORITY[level].label} now${d?.replanned ? ": its machines are planned again with it first" : ""}`);
      onDone?.(d);
      onClose();
    } catch (e) {
      showError("Priority not changed", e?.message || "Please try again");
    } finally { setBusy(false); }
  };
  const needsPreview = inProduction && replan;
  const nowLate = (preview?.jobs ?? []).filter((j) => j.lateAfter && !j.lateBefore && !j.isThis);
  const thisLate = (preview?.jobs ?? []).some((j) => j.isThis && j.lateAfter);

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="priority-dialog">
        <ModalHeader pb={1}>
          <Text fontSize="md">{`Priority of ${job?.number ?? ""}`}</Text>
          <Text fontSize="xs" fontWeight="normal" color="fg.subtle">Every machine's queue puts its cards by priority, then by delivery date</Text>
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <Grid templateColumns={{ base: "1fr 1fr", md: "repeat(4, 1fr)" }} gap={2} mb={4} role="radiogroup" aria-label="Priority">
            {Object.entries(PRIORITY).map(([k, p]) => (
              <Box key={k} as="button" type="button" role="radio" aria-checked={level === k} onClick={() => setLevel(k)} data-testid={`priority-${k}`}
                textAlign="left" p={3} borderRadius="lg" border="2px solid" borderColor={level === k ? `${p.color === "gray" ? "brand" : p.color}.400` : "border.default"}
                bg={level === k ? `${p.color}.50` : "white"} _hover={{ borderColor: `${p.color === "gray" ? "brand" : p.color}.300` }} transition="all .15s">
                <Flex align="center" gap={2}>
                  <Text fontSize="lg" aria-hidden>{p.icon || "•"}</Text>
                  <Text fontWeight="700" color="fg.heading">{p.label}</Text>
                  {job?.priority === k && <Badge ml="auto" fontSize="9px" variant="outline">now</Badge>}
                </Flex>
                <Text mt={1} fontSize="xs" color="fg.subtle">{p.hint}</Text>
              </Box>
            ))}
          </Grid>
          <Text fontSize="sm" fontWeight="600" mb={1}>Why</Text>
          <Textarea size="sm" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: the client called, needs it by Friday" data-testid="priority-reason" />
          {reason && shortReason && <Text mt={1} fontSize="xs" color="orange.600">At least 5 characters</Text>}
          {inProduction ? (
            <Checkbox mt={3} size="sm" isChecked={replan} onChange={(e) => setReplan(e.target.checked)} data-testid="priority-replan">
              Plan its machines again with it first (its steps not started are booked first; the jobs behind it move later)
            </Checkbox>
          ) : (
            <Text mt={3} fontSize="xs" color="fg.subtle">{`${job?.number} is not in production yet: its steps are booked by this priority when it is sent.`}</Text>
          )}

          {preview && (
            <Box mt={4} border="1px solid" borderColor="border.default" borderRadius="lg" overflow="hidden" data-testid="priority-preview">
              <Flex px={3} py={2} bg="bg.subtle" justify="space-between" align="center" wrap="wrap" gap={2}>
                <Text fontSize="sm" fontWeight="600">What changes</Text>
                <Flex gap={2} wrap="wrap">
                  {thisLate && <Badge colorScheme="red" variant="subtle" fontSize="10px" textTransform="none" data-testid="priority-this-late">{`${job?.number} would still end after its delivery date`}</Badge>}
                  {nowLate.length > 0
                    ? <Badge colorScheme="red" variant="solid" fontSize="10px" textTransform="none">{`${nowLate.length} other job${nowLate.length === 1 ? "" : "s"} would become late`}</Badge>
                    : preview.jobs?.length ? <Badge colorScheme="green" variant="subtle" fontSize="10px" textTransform="none">No other job becomes late</Badge> : null}
                </Flex>
              </Flex>
              {preview.note && <Text px={3} py={2} fontSize="xs" color="fg.muted">{preview.note}</Text>}
              {(preview.jobs ?? []).length > 0 && (
                <Table size="sm">
                  <Thead><Tr><Th>Work Order</Th><Th>Priority</Th><Th>Delivery</Th><Th>Ends now</Th><Th>Would end</Th><Th isNumeric>Change</Th><Th>On time?</Th></Tr></Thead>
                  <Tbody>
                    {preview.jobs.map((j) => (
                      <Tr key={j.id} bg={j.isThis ? "blue.50" : j.lateAfter && !j.lateBefore ? "red.50" : undefined} data-testid={`preview-${j.number}`}>
                        <Td fontSize="xs" fontWeight="600">{j.number}{j.isThis ? " (this)" : ""}</Td>
                        <Td><PriorityBadge priority={j.isThis ? level : j.priority} showNormal /></Td>
                        <Td fontSize="xs">{j.due ? formatDate(j.due) : "-"}</Td>
                        <Td fontSize="xs">{j.endBefore ? formatDateTime(j.endBefore) : "-"}</Td>
                        <Td fontSize="xs" fontWeight="600">{j.endAfter ? formatDateTime(j.endAfter) : "-"}</Td>
                        <Td fontSize="xs" isNumeric color={j.movedMinutes > 0 ? "orange.600" : j.movedMinutes < 0 ? "green.600" : undefined}>{moved(j.movedMinutes)}</Td>
                        <Td fontSize="xs">
                          {j.lateAfter
                            ? <Badge colorScheme="red" variant={j.lateBefore ? "subtle" : "solid"} fontSize="10px" textTransform="none">{j.lateBefore ? "Late already" : "Becomes late"}</Badge>
                            : <Badge colorScheme="green" variant="subtle" fontSize="10px" textTransform="none">{j.due ? "On time" : "No delivery date"}</Badge>}
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              )}
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          {needsPreview && <Button size="sm" variant="outline" onClick={see} isLoading={busy && !preview} isDisabled={shortReason} data-testid="priority-see">See what changes</Button>}
          <Button size="sm" colorScheme={level === "urgent" ? "red" : "blue"} onClick={confirm} isLoading={busy && (!needsPreview || !!preview)}
            isDisabled={shortReason || (needsPreview && !preview)} data-testid="priority-confirm">
            {needsPreview ? (nowLate.length ? "Confirm anyway" : "Confirm and plan again") : "Save priority"}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
