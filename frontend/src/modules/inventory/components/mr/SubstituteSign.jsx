import { useState } from "react";
import { Box, Button, Text, Tooltip } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import apiClient from "../../../../api/client";
import { useUser } from "../../../../Admin/context/UserContext";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { ReasonDialog } from "../../../../shared/doc";

/**
 * Another paper used instead of the one asked (owner 2027-01-01): who chose it, and who signed for it with how it was
 * agreed. It is issued only once it is signed; who chose it does not sign for it themselves
 */
export default function SubstituteSign({ mrId, row }) {
  const { hasPermission } = usePermission();
  const { user } = useUser();
  const { showSuccess } = useCustomToast();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const s = row.substitute;
  if (s.ok) return <Text fontSize="xs" color="green.700" data-testid="substitute-signed">{`Signed by ${s.okBy?.name ?? "-"}: ${s.note}`}</Text>;
  const own = !!s.by?._id && String(s.by._id) === String(user?._id);
  const why = !hasPermission("materialRequisition_substitute_signoff") ? "You do not have the right to sign for another paper"
    : own && !hasPermission("materialRequisition_substituteOwn") ? "You chose it: someone else signs for it" : "";
  return (
    <Box>
      <Text as="span" fontSize="xs" color="orange.700">{`Chosen by ${s.by?.name ?? "-"}, not signed `}</Text>
      <Tooltip label={why} isDisabled={!why} hasArrow shouldWrapChildren>
        <Button size="xs" variant="link" colorScheme="blue" fontSize="2xs" isDisabled={!!why} onClick={() => setOpen(true)} data-testid="substitute-sign">Sign…</Button>
      </Tooltip>
      <ReasonDialog isOpen={open} title={`Sign for ${row.itemName}`} prompt="It is used instead of the paper asked." placeholder="How it was agreed (e.g. the customer said yes on the phone)" confirmLabel="Sign" colorScheme="blue" minLength={5} onClose={() => setOpen(false)}
        onConfirm={async (note) => {
          await apiClient.post(`/inventory/material-requisition/${mrId}/lines/${row._id}/sign-substitute`, { note });
          setOpen(false);
          showSuccess("Signed", row.itemName);
          client.invalidateQueries({ queryKey: ["inventory"] });
        }} />
    </Box>
  );
}
