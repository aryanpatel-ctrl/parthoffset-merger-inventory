import { HStack, Text } from "@chakra-ui/react";

/** The pill colour of each status word (owner 2026-12-14, the final flow's three statuses) */
const TONE = {
  "Execution Completed": "green", Closed: "gray", Cancelled: "gray", "In Progress": "blue", Paused: "orange", Ready: "teal", "Waiting for Input": "gray", Released: "gray",
  "Not Required": "gray", Pending: "orange", "Partially Approved": "orange", "On Hold": "orange", "Rework Required": "red", Rejected: "red", Approved: "green",
  "Not Available": "gray", "Available for Transfer": "teal", "Partially Transferred": "teal", "In Transit": "purple", Received: "green", "Fully Transferred": "green",
};

/**
 * A step's three statuses side by side (owner 2026-12-14: production, QC approval and transfer are separate events):
 * Production, QC and Transfer, each in the document's words; one with none (QC before anything was made, Transfer of
 * the last step or before a job worker) is left out
 */
export default function ProcessStatuses({ statuses, testId, size = "sm" }) {
  if (!statuses) return null;
  const parts = [["Production", statuses.production], ["QC", statuses.qc], ["Transfer", statuses.transfer]].filter(([, v]) => v);
  return (
    <HStack spacing={2} wrap="wrap" data-testid={testId}>
      {parts.map(([k, v]) => (
        <HStack key={k} spacing={1} px={2} py="1px" borderRadius="full" bg={`${TONE[v] ?? "gray"}.50`} borderWidth="1px" borderColor={`${TONE[v] ?? "gray"}.200`} data-testid={testId ? `${testId}-${k.toLowerCase()}` : undefined}>
          <Text fontSize={size === "xs" ? "10px" : "xs"} color="fg.subtle">{k}</Text>
          <Text fontSize={size === "xs" ? "10px" : "xs"} fontWeight="600" color={`${TONE[v] ?? "gray"}.700`}>{v}</Text>
        </HStack>
      ))}
    </HStack>
  );
}
