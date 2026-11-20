import { useEffect, useState } from "react";
import { Box, Checkbox, HStack, Text, VStack } from "@chakra-ui/react";
import { apiClient } from "../../../../../api";

/**
 * Other processes (owner 2026-11-17): the factory's own process types (Setup › Process Types) a SOB asks, ticked here.
 * A ticked one goes on its Job Card's steps; one made inactive since stays ticked (it can be unticked). Nothing shows
 * when the factory has none of its own
 */
export default function OtherProcesses({ value = [], onChange, isDisabled }) {
  const [types, setTypes] = useState([]);
  useEffect(() => {
    let live = true;
    apiClient.get("/inventory/process-types").then((res) => {
      if (live) setTypes((Array.isArray(res?.data) ? res.data : []).filter((t) => !t.builtIn));
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  const ticked = Array.isArray(value) ? value : [];
  const shown = types.filter((t) => t.status === 1 || ticked.includes(t.code));
  if (!shown.length) return null;
  const toggle = (code, on) => onChange(on ? [...new Set([...ticked, code])] : ticked.filter((c) => c !== code));
  return (
    <Box data-testid="sob-other-processes">
      <Text fontWeight="bold" fontSize="md" color="#275B9B" mb={2}>Other processes</Text>
      <VStack align="stretch" spacing={1}>
        {shown.map((t) => (
          <HStack key={t.code} spacing={2} align="center" width="fit-content">
            <Checkbox size="lg" isChecked={ticked.includes(t.code)} onChange={(e) => toggle(t.code, e.target.checked)} isDisabled={isDisabled}>
              <Text as="span" fontSize="sm" fontWeight="medium" color="gray.700" userSelect="none">{t.label}{t.status !== 1 ? " (inactive)" : ""}</Text>
            </Checkbox>
          </HStack>
        ))}
      </VStack>
    </Box>
  );
}
