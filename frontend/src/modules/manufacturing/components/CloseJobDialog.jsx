import { useEffect, useState } from "react";
import {
  Box, Button, FormControl, FormLabel, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text, Textarea,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpFields } from "../../../shared/erp";

/** A closed job's figures, as its close freezes them (also shown on a closed job's page) */
export function ClosureFigures({ figures, testId }) {
  if (!figures) return null;
  return (
    <Box data-testid={testId}>
      <ErpFields columns={[
        [
          { label: "Pieces to make", value: formatNumber(figures.toMake) },
          { label: "Received", value: formatNumber(figures.received) },
          { label: "Accepted by QC", value: formatNumber(figures.accepted) },
          { label: "Rejected by QC", value: formatNumber(figures.rejected) },
        ],
        [
          { label: "Material issued", value: formatMoney(figures.materialIssued) },
          { label: "Material returned", value: formatMoney(figures.materialReturned) },
          { label: "Material used", value: formatMoney(figures.materialUsed) },
          { label: "Machine and labour", value: formatMoney(figures.operating) },
          { label: "Total", value: formatMoney(figures.total) },
          { label: "Per piece", value: formatMoney(figures.perPiece) },
        ],
      ]} />
    </Box>
  );
}

/**
 * Close (manufacturing F8; ERPNext: the Work Order's Close): what stops it now, else what it does (its untouched
 * Operation Cards cancelled, what its MRs hold freed) and the figures it freezes; a reason
 */
export default function CloseJobDialog({ isOpen, onClose, job, onSave, busy }) {
  const [check, setCheck] = useState(null);
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!isOpen || !job) return undefined;
    let live = true;
    setCheck(null);
    setReason("");
    apiClient.get(`/production-jobs/${job._id ?? job.id}/close-check`).then((res) => live && setCheck(res.data)).catch(() => live && setCheck({ failed: true }));
    return () => { live = false; };
  }, [isOpen, job]);
  if (!job) return null;
  const blocked = !!check?.blocks?.length;

  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="close-dialog">
        <ModalHeader fontSize="lg">{`Close ${job.number}?`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!check && <Text fontSize="sm" color="fg.subtle">Checking the job…</Text>}
          {check?.failed && <Text fontSize="sm" color="indicator.red.fg">Could not check the job.</Text>}
          {check && !check.failed && (
            <Box display="grid" gap={4}>
              {blocked ? (
                <Box px={4} py={2.5} borderRadius="md" bg="notice.orange.bg" color="notice.orange.fg" fontSize="sm" data-testid="close-blocks">
                  <Text fontWeight="semibold" mb={1}>Not yet:</Text>
                  {check.blocks.map((b) => <Text key={b} mb={1}>{`• ${b}`}</Text>)}
                </Box>
              ) : (
                <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm" data-testid="close-does">
                  Close ends the job short: nothing more is made on it, and a closed job is final.
                  {check.cancels.length > 0 && ` Its untouched Operation Cards are cancelled (${check.cancels.join(", ")}).`}
                  {check.frees.length > 0 && ` What its MRs still hold is freed (${check.frees.join(", ")}).`}
                  {(check.leftovers ?? []).length > 0 && ` Its work in process still holds ${check.leftovers.join(", ")}: after the close, Return leftovers sends it back to the store.`}
                </Box>
              )}
              <Box>
                <Text fontSize="sm" fontWeight="semibold" mb={2}>Its figures, frozen at close</Text>
                <ClosureFigures figures={check.figures} testId="close-figures" />
              </Box>
              {!blocked && (
                <FormControl isRequired>
                  <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Why it is closed</FormLabel>
                  <Textarea size="sm" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. client took the 9,600 made; the rest is not needed" />
                </FormControl>
              )}
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Not now</Button>
          <Button size="sm" variant="primary" colorScheme="red" onClick={() => onSave(reason.trim())} isLoading={busy} isDisabled={!check || check.failed || blocked || reason.trim().length < 5}>Close job</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
