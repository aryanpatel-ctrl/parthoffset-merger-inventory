/**
 * The QC of a received plate, block or die (owner 2026-12-26: Details > Sent > Received > QC > Ready), shared by the
 * five Process Approval pages. The dialog: how many passed and how many were rejected; rejected ones say whose mistake
 * (the vendor's: it remakes from its own, our stock at the vendor stays; ours: the remake comes out of our stock there)
 * and what is wrong, and go back to the vendor for a remake. The panel: our stock at the vendor and every check made.
 */
import { useEffect, useState } from "react";
import { Box, FormControl, HStack, Radio, RadioGroup, SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { ReasonDialog } from "../../../shared/doc";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";

const docOf = (res) => res?.data?.data ?? res?.data ?? null;
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const plural = (n, piece) => `${n} ${piece}${Number(n) === 1 ? "" : "s"}`;
const th = { px: "6px", py: "4px", fontSize: "0.72rem", textTransform: "none", letterSpacing: 0 };
const td = { px: "6px", py: "4px", fontSize: "0.75rem" };

export function StepQcDialog({ isOpen, onClose, path, step, onDone }) {
  const pieces = Number(step?.qc?.pieces || 0);
  const piece = step?.qc?.piece || "piece";
  const [passed, setPassed] = useState("");
  const [rejected, setRejected] = useState("0");
  const [fault, setFault] = useState("");

  useEffect(() => {
    if (isOpen) { setPassed(String(pieces)); setRejected("0"); setFault(""); }
  }, [isOpen, pieces]);

  const rej = Number(rejected || 0);
  const validate = () => {
    const p = Number(passed || 0);
    if (![p, rej].every((n) => Number.isInteger(n) && n >= 0)) return "Passed and rejected are whole numbers, 0 or more";
    if (p + rej !== pieces) return `Passed and rejected add up to the ${plural(pieces, piece)} received (${p} + ${rej})`;
    if (rej > 0 && !fault) return "Whose mistake is it: the vendor's or ours?";
    return "";
  };
  const save = async (note) => {
    const res = await apiClient.post(`/${path}/${step._id || step.id}/qc`, { passed: Number(passed || 0), rejected: rej, fault: rej > 0 ? fault : undefined, note: note || undefined });
    onDone(docOf(res));
  };

  return (
    <ReasonDialog
      isOpen={isOpen}
      title={`QC: ${step?.number || ""}`}
      prompt={`${plural(pieces, piece)} came in. All passed: it is Ready. Rejected ones go back to the vendor to be made again.`}
      placeholder={rej > 0 ? "What is wrong with the rejected ones" : "Note (optional)"}
      confirmLabel={rej > 0 ? "Send back for a remake" : "Passed: Ready"}
      colorScheme="blue"
      minLength={0}
      validate={validate}
      onClose={onClose}
      onConfirm={save}
    >
      <SimpleGrid columns={2} spacing={3} mb={2}>
        <FormControl><CustomFormLabel>Passed</CustomFormLabel>
          <CustomInput type="number" min={0} value={passed} onChange={(e) => { setPassed(e.target.value); setRejected(String(Math.max(0, pieces - Number(e.target.value || 0)))); }} data-testid="step-qc-passed" /></FormControl>
        <FormControl><CustomFormLabel>Rejected</CustomFormLabel>
          <CustomInput type="number" min={0} value={rejected} onChange={(e) => { setRejected(e.target.value); setPassed(String(Math.max(0, pieces - Number(e.target.value || 0)))); }} data-testid="step-qc-rejected" /></FormControl>
      </SimpleGrid>
      {rej > 0 && (
        <FormControl mb={2}>
          <CustomFormLabel>Whose mistake</CustomFormLabel>
          <RadioGroup size="sm" value={fault} onChange={setFault} data-testid="step-qc-fault">
            <HStack spacing={4} flexWrap="wrap">
              <Radio value="vendor" data-testid="step-qc-fault-vendor">The vendor's: it remakes from its own stock</Radio>
              <Radio value="ours" data-testid="step-qc-fault-ours">Ours: the remake uses our stock at the vendor</Radio>
            </HStack>
          </RadioGroup>
        </FormControl>
      )}
    </ReasonDialog>
  );
}

/** Our stock at the step's vendor (when we keep some there) and every QC made, with whose mistake */
export function StepQcPanel({ step }) {
  const stock = step?.vendorStock;
  const checks = step?.qc?.checks || [];
  const piece = step?.qc?.piece || "piece";
  if (!stock?.tracked && !checks.length) return null;
  return (
    <Box data-testid="step-qc-panel">
      {stock?.tracked && (
        <Text fontSize="xs" mb={checks.length ? 2 : 0} data-testid="step-vendor-stock">
          {`Our ${stock.label.toLowerCase()} at ${stock.supplierName}: ${Number(stock.balance).toLocaleString("en-IN")} left`}
          {stock.usedHere ? ` (${plural(stock.usedHere, piece)} for this one)` : ""}
        </Text>
      )}
      {checks.length > 0 && (
        <Box overflowX="auto">
          <Table size="sm" data-testid="step-qc-checks">
            <Thead><Tr><Th {...th}>When</Th><Th {...th}>Round</Th><Th {...th} isNumeric>Checked</Th><Th {...th} isNumeric>Passed</Th><Th {...th} isNumeric>Rejected</Th><Th {...th}>Whose mistake</Th><Th {...th}>Note</Th><Th {...th}>By</Th></Tr></Thead>
            <Tbody>
              {checks.map((c) => (
                <Tr key={c._id || c.id} opacity={c.cancelledAt ? 0.55 : 1}>
                  <Td {...td}>{when(c.decidedAt)}</Td>
                  <Td {...td}>{c.roundNo}</Td>
                  <Td {...td} isNumeric>{c.pieces}</Td>
                  <Td {...td} isNumeric>{c.passed}</Td>
                  <Td {...td} isNumeric>{c.rejected}</Td>
                  <Td {...td}>{c.faultWord || "—"}</Td>
                  <Td {...td}>{c.cancelledAt ? `Taken back: ${c.cancelReason || ""}` : c.note || "—"}</Td>
                  <Td {...td}>{c.byName || "—"}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}
    </Box>
  );
}
