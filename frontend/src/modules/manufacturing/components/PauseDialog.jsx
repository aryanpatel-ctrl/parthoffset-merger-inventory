import { Box, Button, Text } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";

/**
 * Pause an Operation Card on its machine (owner 2026-12-03): a short stop only (a tea break, a shift change), its timer
 * stopped until Resume. A machine broken down is not a pause: Machine broken down? opens Complete (what it did before
 * the breakdown), then its Downtime Entry starts from the card.
 */
export default function PauseDialog({ card, onClose, onPause, onBreakdown, busy }) {
  if (!card) return null;
  return (
    <ErpDialog isOpen onClose={onClose} size="sm" testId="pause-dialog" title={`Pause ${card.number}`} saveLabel="Pause" busy={busy} cancelLabel="Close"
      onSave={() => onPause({})}>
      <Text fontSize="sm" color="fg.muted">Its timer stops now: a short stop (a break, a shift change). Resume carries on.</Text>
      <Box mt={4} p={3} borderRadius="md" border="1px solid" borderColor="red.200" bg="red.50">
        <Text fontSize="sm" fontWeight="600" color="red.700">{`${card.machineName ?? "The machine"} broken down?`}</Text>
        <Text fontSize="xs" color="red.700" mt={0.5}>Complete it first (what it did before the breakdown), then start the downtime.</Text>
        <Button mt={2} size="sm" colorScheme="red" onClick={onBreakdown} isDisabled={busy} data-testid="pause-breakdown">Machine broken down</Button>
      </Box>
    </ErpDialog>
  );
}
