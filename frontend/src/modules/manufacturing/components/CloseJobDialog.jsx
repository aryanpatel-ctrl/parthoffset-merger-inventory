import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Link, Text, Textarea } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { docPageOf } from "../../../shared/doc/docPages.js";
import { ErpFields } from "../../../shared/erp";

/** A closed job's figures, as its close freezes them (also shown on a closed job's page); no cost for now (owner 2026-11-17) */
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
      ]} />
    </Box>
  );
}

/**
 * Close (manufacturing F8; ERPNext: the Work Order's Close): what stops it now, else what it does (its untouched
 * Operation Cards cancelled, what its MRs hold freed) and the figures it freezes; a reason
 */
/** A blocker's text with each document it names opening that document */
function Linked({ text, docs }) {
  const pages = docs.map((d) => ({ ...d, to: docPageOf(d.docType, d.id) })).filter((d) => d.to);
  if (!pages.length) return text;
  const parts = text.split(new RegExp(`(${pages.map((d) => d.number.replace(/[-]/g, "\\-")).join("|")})`));
  return parts.map((part, i) => {
    const doc = pages.find((d) => d.number === part);
    return doc ? <Link key={i} as={RouterLink} to={doc.to} color="inherit" textDecoration="underline" fontWeight="semibold" data-testid="close-block-link">{part}</Link> : part;
  });
}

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
  // A completed job is closed after its check, no why needed (owner 2026-12-14); a submitted one ends short and says why
  const done = job.status === "completed";

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} size="2xl" scroll testId="close-dialog" title={done ? `Close the finished ${job.number}?` : `Close ${job.number}?`} saveLabel="Close job" cancelLabel="Not now" danger busy={busy} saveDisabled={!check || check.failed}
      problems={[blocked ? "It can't be closed yet: see what stops it above" : "", !done && reason.trim().length < 5 ? "Say why it is closed (5 characters or more)" : ""]} onSave={() => onSave(reason.trim())}>
          {!check && <Text fontSize="sm" color="fg.subtle">Checking the job…</Text>}
          {check?.failed && <Text fontSize="sm" color="indicator.red.fg">Could not check the job.</Text>}
          {check && !check.failed && (
            <Box display="grid" gap={4}>
              {blocked ? (
                <Box px={4} py={2.5} borderRadius="md" bg="notice.orange.bg" color="notice.orange.fg" fontSize="sm" data-testid="close-blocks">
                  <Text fontWeight="semibold" mb={1}>Not yet:</Text>
                  {(check.blockLinks ?? check.blocks.map((text) => ({ text, docs: [] }))).map((b) => <Text key={b.text} mb={1}>• <Linked text={b.text} docs={b.docs} /></Text>)}
                </Box>
              ) : (
                <Box px={4} py={2.5} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm" data-testid="close-does">
                  {done ? "Its checks pass: received, inspected, nothing left at a job worker or in its work in process. Closed, its figures are frozen and nothing more changes on it." : "Close ends the job short: nothing more is made on it, and a closed job is final."}
                  {check.cancels.length > 0 && ` Its untouched Operation Cards are cancelled (${check.cancels.join(", ")}).`}
                  {check.frees.length > 0 && ` What its MRs still hold is freed (${check.frees.join(", ")}).`}
                  {(check.cancelsMrs ?? []).length > 0 && ` Its MRs not approved yet are cancelled: a closed job takes no more material (${check.cancelsMrs.join(", ")}).`}
                  {(check.leftovers ?? []).length > 0 && ` Its work in process still holds ${check.leftovers.join(", ")}: after the close, the Work Order's Return Components sends it back to the store.`}
                </Box>
              )}
              <Box>
                <Text fontSize="sm" fontWeight="semibold" mb={2}>Its figures, frozen at close</Text>
                <ClosureFigures figures={check.figures} testId="close-figures" />
              </Box>
              {!blocked && !done && (
                <FormControl isRequired>
                  <FormLabel fontSize="xs" color="fg.subtle" mb={1}>Why it is closed</FormLabel>
                  <Textarea size="sm" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. client took the 9,600 made; the rest is not needed" />
                </FormControl>
              )}
            </Box>
          )}
    </ErpDialog>
  );
}
