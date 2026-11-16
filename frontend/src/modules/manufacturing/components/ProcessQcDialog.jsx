import { useEffect, useState } from "react";
import { Box, Button, FormControl, FormLabel, Grid, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import QcReadings from "./QcReadings";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { judgeRow, readingsBody } from "./qcRules";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };

/**
 * An Operation Card's in-process quality check (backend/docs/erpnext-gap-review.md J5; ERPNext: Quality Inspection, In
 * Process, against a Job Card): its operation's check list for its product's category, the readings judged as typed;
 * accepted when all pass, else rejected. A step with no check list says where to set one up
 */
export default function ProcessQcDialog({ cardId, onClose, onSave, busy }) {
  const [form, setForm] = useState(null);
  const [rows, setRows] = useState([]);
  const [head, setHead] = useState({ inspectionDate: "", sampleSize: "1", note: "" });
  useEffect(() => {
    let live = true;
    apiClient.get(`/process-quality-checks/opc/${cardId}/form`).then((res) => {
      if (!live) return;
      setForm(res.data);
      setRows(res.data.checks.map((c) => ({ ...c, note: "" })));
      setHead({ inspectionDate: res.data.today, sampleSize: "1", note: "" });
    }).catch(() => live && setForm({ failed: true }));
    return () => { live = false; };
  }, [cardId]);
  const failed = rows.some((r) => judgeRow(r) === "fail");
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="process-qc-dialog">
        <ModalHeader fontSize="lg">{`In-process check${form?.card ? `: ${form.card.number} · ${form.card.label}` : ""}`}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!form && <Text fontSize="sm" color="fg.subtle">Reading the card…</Text>}
          {form?.failed && <LoadProblem what="the card" />}
          {form?.hint && <Text fontSize="sm" color="indicator.orange.fg" data-testid="process-qc-hint">{form.hint}.</Text>}
          {form?.checkList && (
            <Box display="grid" gap={4}>
              <Text fontSize="xs" color="fg.subtle">{`Check list ${form.checkList.name}`}</Text>
              <Grid templateColumns={{ base: "1fr 1fr", md: "10rem 10rem" }} gap={4}>
                <FormControl><FormLabel {...label}>Date</FormLabel><Input type="date" {...field} value={head.inspectionDate} max={form.today} onChange={(e) => setHead((h) => ({ ...h, inspectionDate: e.target.value }))} /></FormControl>
                <FormControl><FormLabel {...label}>Sample (sheets or pieces)</FormLabel><Input type="number" min={1} {...field} value={head.sampleSize} onChange={(e) => setHead((h) => ({ ...h, sampleSize: e.target.value }))} aria-label="Sample size" /></FormControl>
              </Grid>
              <QcReadings testId="process-qc-readings" rows={rows} onChange={setRows} />
              <FormControl><FormLabel {...label} color={failed ? "indicator.red.fg" : "fg.subtle"}>{failed ? "A reading failed: it is saved as rejected. Say what is done about it" : "Note"}</FormLabel>
                <Input {...field} value={head.note} onChange={(e) => setHead((h) => ({ ...h, note: e.target.value }))} aria-label="Note" /></FormControl>
            </Box>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
          {form?.checkList && <Button size="sm" variant="primary" colorScheme={failed ? "red" : undefined} isLoading={busy} isDisabled={failed && !head.note.trim()}
            onClick={() => onSave({ ...head, sampleSize: Number(head.sampleSize || 1), checks: readingsBody(rows) })}>{failed ? "Save as rejected" : "Save as accepted"}</Button>}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
