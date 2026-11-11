import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Box, Button, Text } from "@chakra-ui/react";
import { materialRequisitionService } from "../../../api/services/inventoryModule.service";
import { getErrorMessage } from "../../../api/query";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";

const n = (v) => Number(v || 0).toLocaleString("en-IN");

/**
 * Bottom of the SOB page (user decision 2026-10-23), by the server's mode:
 *   - increase: the sales order grew (e.g. 10,000 → 16,000) after its Job Card and MR were made. "Create supplementary
 *     MR" grows the Job Card (its sheets as far as the grown row needs more than the card prints) and makes a
 *     supplementary MR (draft) for the extra paper, then opens it. When the card already prints the extra copies (a
 *     small row of a ganged sheet), no paper is asked: "Update the Job Card" grows it alone.
 *   - missing: the Job Card needs more paper than its MRs ask (e.g. the increase's MR was cancelled): the same button
 *     asks for the missing sheets.
 *   - undo: the order went back down to before an increase whose MR is not bought yet: "Undo the increase" cancels that
 *     MR and the Job Card shrinks back.
 * A job on its Job Material Demand (`demand`) raises no MR: the increase grows the Job Card and its demand, Material
 * Planning buys what is short, and undo takes both back.
 * Hidden when the order, the Job Card and its MRs agree.
 * @param {string} sobId
 */
export default function OrderIncreasePanel({ sobId }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const [busy, setBusy] = useState(false);
  const query = useQuery({
    queryKey: ["inventory", "orderIncrease", sobId],
    queryFn: ({ signal }) => materialRequisitionService.orderIncrease(sobId, { signal }),
    enabled: !!sobId && hasPermission("materialRequisition_read"),
    staleTime: 0,
  });
  const st = query.data?.data;
  if (!st) return null;
  if (!st.applies) {
    // Nothing to do here, but the order and the Job Card do not agree (smaller than the Job Card, on several Job
    // Cards): the server's reason says where to change it. Quiet when they agree or no Job Card is made yet.
    const quiet = st.extra === 0 || (!st.jobCard && /^No Job Card yet/.test(st.reason || ""));
    if (!st.reason || quiet) return null;
    return (
      <Box mt={4} mb={2} px={4} py={3} border="1px solid" borderColor="gray.200" bg="gray.50" borderRadius="md" role="region" aria-label="Order quantity">
        <Text fontSize="sm" color="gray.700">{st.reason}</Text>
      </Box>
    );
  }

  const undo = async () => {
    setBusy(true);
    try {
      const res = await materialRequisitionService.undoOrderIncrease(sobId);
      showSuccess("Increase undone", res?.message || "The Job Card is back to the order quantity");
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
    } catch (error) {
      showError("Could not undo the increase", getErrorMessage(error, "Something went wrong"));
      query.refetch();
    } finally {
      setBusy(false);
    }
  };

  const canAct = hasPermission("materialRequisition_create");
  // Undo cancels the increase's MRs (and deletes a rejected one): the server asks for those rights
  const canUndo = st.demand ? hasPermission("materialRequisition_update") : hasPermission("materialRequisition_cancel")
    && (!(st.undoMrs || []).some((m) => m.mrStatus === "rejected") || hasPermission("materialRequisition_delete"));
  const jcName = st.jobCard?.jobCardNo || "The Job Card";

  if (st.mode === "undo") {
    return (
      <Box mt={4} mb={2} px={4} py={3} border="1px solid" borderColor="orange.200" bg="orange.50" borderRadius="md" role="region" aria-label="Order increase">
        <Text fontSize="sm" fontWeight="semibold" color="orange.800">
          Order back down: {n(st.from)} → {n(st.to)}
        </Text>
        <Text fontSize="sm" color="gray.700" mt={1}>
          {st.demand ? `${jcName} and its demand still have ${n(st.from)}.`
            : `${jcName} still has ${n(st.from)}; ${st.undoMr?.requisitionNo} asked for ${(st.undoMrs?.length || 1) > 1 ? "their" : "its"} ${n(st.undoMr?.sheets)} extra sheets.`}
        </Text>
        {st.canUndo ? (
          <>
            <Text fontSize="xs" color="gray.600" mt={1}>
              {st.demand ? `Undo puts ${jcName} and its Job Material Demand back to ${n(st.to)}.`
                : `Undo cancels ${st.undoMr?.requisitionNo} and puts ${jcName} back to ${n(st.to)} (${n(st.undoMr?.sheets)} sheets less).`}
            </Text>
            {canUndo && (
              <Button size="sm" colorScheme="orange" mt={3} onClick={undo} isLoading={busy}>Undo the increase</Button>
            )}
          </>
        ) : (
          <Text fontSize="xs" color="orange.700" mt={1}>{st.reason}</Text>
        )}
      </Box>
    );
  }

  const missing = st.mode === "missing";
  // The card already prints the extra copies: it grows, no paper is asked
  const noPaper = !missing && Number(st.extraSheets) === 0;
  // On its demand: the Job Card grows and the demand follows; no MR is made
  const onDemand = !!st.demand && !missing;
  const grows = noPaper || onDemand;

  const create = async () => {
    setBusy(true);
    try {
      const res = await materialRequisitionService.applyOrderIncrease(sobId, { mode: st.mode, to: st.to, extraSheets: st.extraSheets });
      showSuccess(grows ? "Job Card updated" : "Supplementary MR created", res?.message || "Check it and submit it for approval");
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      const mrId = res?.data?._id || res?.data?.data?._id;
      if (mrId) navigate(`/admin/inventory/material-requisition/${mrId}`);
    } catch (error) {
      showError(grows ? "Could not update the Job Card" : "Could not create the supplementary MR", getErrorMessage(error, "Something went wrong"));
      query.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box mt={4} mb={2} px={4} py={3} border="1px solid" borderColor="blue.200" bg="blue.50" borderRadius="md" role="region" aria-label="Order increase">
      <Text fontSize="sm" fontWeight="semibold" color="blue.800">
        {missing ? `Paper still to ask for: ${n(st.extraSheets)} sheets` : `Order increased: ${n(st.from)} → ${n(st.to)} (+${n(st.extra)})`}
      </Text>
      <Text fontSize="sm" color="gray.700" mt={1}>
        {jcName}
        {missing ? ` (${n(st.to)}) needs ${n(st.extraSheets)} more sheets than its MRs ask` : ""}
        {!missing && st.ups ? ` (UPS ${st.ups})` : ""}
        {!missing && st.extraSheets ? ` needs ${n(st.extraSheets)} more sheets` : ""}
        {noPaper ? " already prints the extra copies" : ""}
        {!missing && st.paperCut > 1 && st.extraJobSheets ? ` of paper (${n(st.extraJobSheets)} job sheets ÷ paper cut ${st.paperCut})` : ""}
        {st.mainMr ? `; ${onDemand ? "its demand" : "its MR"} is ${st.mainMr.requisitionNo}.` : "."}
      </Text>
      {st.canCreate ? (
        <>
          <Text fontSize="xs" color="gray.600" mt={1}>
            {missing
              ? `A supplementary MR asks for the ${n(st.extraSheets)} sheets (the Job Card stays as it is; a draft: check it and submit it for approval).`
              : noPaper
                ? `The Job Card is updated to ${n(st.to)}; no more paper is needed, so no MR is made.`
                : onDemand
                  ? `The Job Card is updated to ${n(st.to)} and its MR grows with it: if stock is short, the ${n(st.extraSheets)} sheets are sent for RFQ from its review. No new MR is made.`
                : `The Job Card is updated to ${n(st.to)} and a supplementary MR asks for the ${n(st.extraSheets)} sheets of paper (a draft: check it and submit it for approval).`}
          </Text>
          {canAct && (
            <Button size="sm" colorScheme="blue" mt={3} onClick={create} isLoading={busy}>{grows ? "Update the Job Card" : "Create supplementary MR"}</Button>
          )}
        </>
      ) : (
        <Text fontSize="xs" color="orange.700" mt={1}>{st.reason}</Text>
      )}
    </Box>
  );
}
