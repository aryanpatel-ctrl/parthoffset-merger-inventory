import { useCallback, useEffect, useState } from "react";
import { Badge, Box, HStack, Text, Textarea, VStack } from "@chakra-ui/react";
import { CustomButton } from "../../../../../shared/components/forms";
import apiClient from "../../../../../api/client";
import { useCustomToast } from "../../../../../hooks/useCustomToast";
import { usePermission } from "../../../../../hooks/usePermission";
import { companyTimeZone } from "../../../../../utils/companyTime";

const small = { height: "1.5rem", fontSize: "0.75rem" };
const when = (at) => new Date(at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: companyTimeZone() });

/**
 * An SOB's approved revisions, and the approval waiting: who it waits for, and Approve or Reject for that person. With no
 * approval rule an SOB is approved as it is completed, so nothing waits here.
 */
export default function SobApprovalPanel({ sobId, isReadOnly = false, onDecided }) {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const [state, setState] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const path = `/sales-order-booking/${sobId}`;

  const load = useCallback(async () => {
    try {
      setState((await apiClient.get(`${path}/approval`)).data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the approval of this SOB");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => { load(); }, [load]);

  const decide = async (decision) => {
    setBusy(true);
    try {
      await apiClient.post(`${path}/decide`, { decision, comment });
      if (decision === "approve") showSuccess("Approved", "The SOB is approved");
      else showSuccess("Sent back", "The SOB is pending again with your reason");
      await onDecided?.();
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the decision");
    } finally {
      setBusy(false);
    }
  };

  // Taken back while it waits, to change it (its status back to pending)
  const takeBack = async () => {
    setBusy(true);
    try {
      await apiClient.patch(path, { salesOrderBookingStatus: "pending" });
      showSuccess("Taken back", "The SOB is pending again: change it and complete it again");
      await onDecided?.();
      await load();
    } catch (err) {
      showError("Not taken back", err.response?.data?.message || err.message || "Could not take the SOB back");
    } finally {
      setBusy(false);
    }
  };

  if (!state || (!state.revisions.length && !state.waiting && !state.lastReason && state.status !== "pending_approval")) return null;
  const { waiting } = state;
  const mayTakeBack = state.status === "pending_approval" && hasPermission("salesOrderBooking_update") && !isReadOnly && !rejecting;
  return (
    <Box w="100%" borderWidth="1px" borderRadius="md" p={2} mb={3} data-testid="sob-approval">
      <VStack alignItems="flex-start" spacing={1}>
        <HStack>
          <Text fontSize="sm" fontWeight="medium">Approval</Text>
          {state.revision && <Badge colorScheme="green" data-testid="sob-revision">{state.revision}</Badge>}
        </HStack>
        {state.lastReason && <Text fontSize="sm" color="red.600" data-testid="sob-last-reason">{`Came back: ${state.lastReason}`}</Text>}
        {waiting && <Text fontSize="sm" color="orange.600" data-testid="sob-waiting">{`Waiting for ${waiting.step}${waiting.steps > 1 ? `, step ${waiting.stepNumber} of ${waiting.steps}` : ""}.`}</Text>}
        {waiting?.mayDecide && hasPermission("salesOrderBooking_approve") && !isReadOnly && !rejecting && (
          <HStack>
            <CustomButton style={small} isLoading={busy} onClick={() => decide("approve")}>Approve</CustomButton>
            <CustomButton variant="outline" style={small} isDisabled={busy} onClick={() => setRejecting(true)}>Reject</CustomButton>
          </HStack>
        )}
        {mayTakeBack && !waiting?.mayDecide && (
          <CustomButton variant="outline" style={small} isLoading={busy} onClick={takeBack}>Take back</CustomButton>
        )}
        {rejecting && (
          <VStack w="100%" alignItems="flex-start" spacing={1}>
            <Textarea size="sm" rows={2} placeholder="Why is it sent back?" aria-label="Reject reason" value={comment} onChange={(e) => setComment(e.target.value)} />
            <HStack>
              <CustomButton style={small} isLoading={busy} onClick={() => decide("reject")}>Send back</CustomButton>
              <CustomButton variant="outline" style={small} isDisabled={busy} onClick={() => setRejecting(false)}>Keep it</CustomButton>
            </HStack>
          </VStack>
        )}
        {state.revisions.map((r) => (
          <Text key={r.revision} fontSize="xs" color="gray.600">{`${r.label}: approved ${when(r.approvedAt)}${r.approvedBy ? ` by ${r.approvedBy}` : ""}${r.reason ? `. ${r.reason}` : ""}`}</Text>
        ))}
      </VStack>
    </Box>
  );
}
