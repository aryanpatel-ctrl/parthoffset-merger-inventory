import { useCallback, useEffect, useState } from "react";
import { Badge, Box, Checkbox, HStack, SimpleGrid, Text, VStack } from "@chakra-ui/react";
import apiClient from "../../../../../api/client";
import { useCustomToast } from "../../../../../hooks/useCustomToast";
import { usePermission } from "../../../../../hooks/usePermission";
import { companyTimeZone } from "../../../../../utils/companyTime";

const when = (at) => new Date(at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: companyTimeZone() });

/**
 * The prepress team's checks on the design being prepared, and the revisions so far. Each check keeps who did it and when,
 * goes with the version when it is sent, and starts fresh for the next. A setting decides whether all are needed first.
 */
export default function PrepressChecks({ artworkId, isReadOnly = false, onSaved }) {
  const { showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const path = `/art-work/${artworkId}/prepress`;

  const load = useCallback(async () => {
    try {
      setState((await apiClient.get(path)).data);
    } catch (err) {
      showError("Prepress checks not loaded", err.message || "Could not load the prepress checks. Reload the page.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => { load(); }, [load]);

  const toggle = async (key, on) => {
    setBusy(true);
    try {
      setState((await apiClient.post(path, { checks: { [key]: on } })).data);
      // A tick is saved at once and moves the ArtWork's version: the form around it takes the new one
      onSaved?.();
    } catch (err) {
      showError("Not saved", err.message || "Could not save the check");
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const preparing = ["pending", "correction_required", "rejected"].includes(state.status);
  const mayTick = preparing && !isReadOnly && hasPermission("artWork_update");
  const left = state.checks.filter((c) => !c.done).length;
  return (
    <Box w="100%" borderWidth="1px" borderRadius="md" p={2} mb={3} data-testid="prepress">
      <VStack alignItems="flex-start" spacing={2}>
        <HStack>
          <Text fontSize="sm" fontWeight="medium">Prepress checks</Text>
          {state.approvedRevision && <Badge colorScheme="green" data-testid="approved-revision">{`Approved ${state.approvedRevision}`}</Badge>}
          {!state.approvedRevision && state.revision && <Badge colorScheme="blue">{`Latest ${state.revision}`}</Badge>}
        </HStack>
        {preparing && (
          <>
            <SimpleGrid w="100%" columns={{ base: 1, md: 4 }} spacing={1}>
              {state.checks.map((c) => (
                <Checkbox key={c.key} size="sm" isChecked={c.done} isDisabled={!mayTick || busy} onChange={(e) => toggle(c.key, e.target.checked)}>
                  <Text fontSize="xs">{c.label}</Text>
                  {c.done && <Text fontSize="xs" color="gray.500">{`${c.by || ""} ${when(c.at)}`}</Text>}
                </Checkbox>
              ))}
            </SimpleGrid>
            <Text fontSize="xs" color={left && state.required ? "orange.600" : "gray.600"} data-testid="prepress-left">
              {left ? `${left} of ${state.checks.length} left${state.required ? ": needed before the design goes out" : ""}` : "All checks done"}
            </Text>
          </>
        )}
        {state.revisions.map((r) => (
          <Text key={r.entryNo} fontSize="xs" color="gray.600">{`${r.revision}${r.kind === "internal" ? " (approved by us)" : ""}: ${when(r.at)}, ${r.checks.length} of ${state.checks.length} checks`}</Text>
        ))}
      </VStack>
    </Box>
  );
}
