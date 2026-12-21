import { useEffect, useState } from "react";
import { Box, FormControl, FormLabel, Grid, Input, Select, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import ErpDialog from "../../../shared/erp/ErpDialog";

const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };

/**
 * First-piece QC (owner 2026-12-20, plan.txt rule 6): QC checks the first piece of a step before its run gives good
 * output. Its process's QC template marked Pass or Defect (any Defect fails it); with no template, Pass or Fail. A fail
 * says what is wrong, so the operator can set it right and ask again
 */
export default function FirstPieceDialog({ cardId, onClose, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [problem, setProblem] = useState(null);
  const [rows, setRows] = useState([]);
  const [verdict, setVerdict] = useState("pass");
  const [note, setNote] = useState("");
  useEffect(() => {
    let live = true;
    apiClient.get(`/process-quality-checks/opc/${cardId}/first-piece`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setRows((res.data.checks || []).map((c) => ({ parameter: c.parameter, result: undefined, note: "" })));
    }).catch((e) => live && setProblem(e));
    return () => { live = false; };
  }, [cardId]);
  const marks = rows.length > 0;
  const unmarked = rows.filter((r) => !r.result).map((r) => r.parameter);
  const failed = marks ? rows.some((r) => r.result === "fail") : verdict === "fail";
  return (
    <ErpDialog isOpen onClose={onClose} size="2xl" scroll testId="first-piece-dialog" title={`First piece QC${form?.card ? `: ${form.card.number} · ${form.card.label}` : ""}`}
      cancelLabel="Close" busy={busy} danger={failed} showSave={!!form} saveLabel={failed ? "Save as fail" : "Save as pass"}
      problems={[unmarked.length ? `Mark each parameter Pass or Defect: ${unmarked.join(", ")}` : "", failed && !marks && !note.trim() ? "Say what is wrong (a note)" : ""]}
      onSave={() => onSave(marks ? { checks: rows.map((r) => ({ parameter: r.parameter, result: r.result, note: r.note?.trim() || null })), note: note.trim() || null }
        : { result: verdict, note: note.trim() || null })}>
      {problem ? <LoadProblem what="First piece QC" error={problem} /> : !form ? <Text fontSize="sm" color="fg.muted">Loading…</Text> : (
        <Box>
          {marks ? (
            <Box borderWidth="1px" borderColor="border.default" borderRadius="md" mb={4} data-testid="first-piece-marks">
              <Text fontSize="xs" color="fg.subtle" px={3} pt={2}>{form.checkList?.name}</Text>
              {rows.map((r, i) => (
                <Grid key={r.parameter} templateColumns={{ base: "1fr", md: "1fr 9rem 1fr" }} gap={3} px={3} py={2} alignItems="center" borderTopWidth={i ? "1px" : 0} borderColor="border.default">
                  <Text fontSize="sm">{r.parameter}</Text>
                  <Select size="sm" value={r.result || ""} aria-label={`${r.parameter}: Pass or Defect`} data-testid={`first-piece-mark-${i}`}
                    color={r.result === "fail" ? "indicator.red.fg" : undefined} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, result: e.target.value || undefined } : x)))}>
                    <option value="">Mark…</option><option value="pass">Pass</option><option value="fail">Defect</option>
                  </Select>
                  <Input size="sm" value={r.note || ""} maxLength={300} placeholder="Note" aria-label={`${r.parameter} note`} onChange={(e) => setRows((xs) => xs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
                </Grid>
              ))}
            </Box>
          ) : (
            <FormControl mb={4} maxW="12rem">
              <FormLabel {...label}>The first piece</FormLabel>
              <Select size="sm" value={verdict} onChange={(e) => setVerdict(e.target.value)} data-testid="first-piece-verdict">
                <option value="pass">Pass</option><option value="fail">Fail</option>
              </Select>
            </FormControl>
          )}
          <FormControl>
            <FormLabel {...label}>{failed ? "What is wrong" : "Note"}</FormLabel>
            <Input size="sm" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} data-testid="first-piece-note" />
          </FormControl>
        </Box>
      )}
    </ErpDialog>
  );
}
