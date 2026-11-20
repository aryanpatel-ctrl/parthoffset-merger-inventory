import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Box, Button, HStack, Text } from "@chakra-ui/react";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";

/**
 * The manufacturing pages' shared parts (owner 2026-11-17, as Work Orders and Issue Material):
 *   lists, the Job Sheet Preparation look: StatusTabs (one tab per status, each in its colour, the chosen one filled,
 *   no status dropdown) and StatusBadge (a status as a solid badge in its colour)
 *   documents: useEditing (View reads only; the /edit/ address acts) and DocSteps (the document's own status bar,
 *   only the steps reached open their story, shown under it)
 *
 * tabs: { key: { label, color, statuses: [...] } } in the order of the work, "all" first
 */
export function StatusTabs({ tabs, tab, onTab, testId }) {
  return (
    <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid={testId}>
      {Object.entries(tabs).map(([key, t]) => (
        <Button key={key} size="xs" variant="ghost" borderRadius="sm" bg={tab === key ? t.color : "transparent"} color={tab === key ? "white" : t.color}
          boxShadow={tab === key ? "xs" : "none"} onClick={() => onTab(key)} _hover={{ bg: tab === key ? t.color : "gray.100" }}
          fontWeight="700" px={2.5} h="22px" fontSize="11px" aria-pressed={tab === key}>
          {t.label}
        </Button>
      ))}
    </HStack>
  );
}

/** A status as a solid badge in its tab's colour (a status with no tab of its own: gray, its words) */
export function StatusBadge({ tabs, status, label }) {
  const t = tabs[status] ?? { label: label ?? String(status ?? "").replace(/_/g, " "), color: "#718096" };
  return (
    <Box as="span" display="inline-block" bg={t.color} color="white" fontSize="xs" fontWeight="600" px={2.5} py={0.5} borderRadius="md" whiteSpace="nowrap" data-status={status}>
      {label ?? t.label}
    </Box>
  );
}

/** The document's page opened to act on it: its /edit/ address (its plain address reads only) */
export const useEditing = () => useLocation().pathname.includes("/edit/");

/**
 * The document's own steps (StatusFlowStepper, as the MR and Work Order pages): `steps` [{ step, label }], `current` the
 * step it stands at, `info` { [step]: node } each step's story. A step reached opens its story under the bar; a step not
 * reached does not open. `stopped`: the current step drawn red (on hold, stopped)
 */
export function DocSteps({ steps, current, info = {}, testId = "doc-steps", stopped = false }) {
  const [viewed, setViewed] = useState(null);
  // A step reached or undone: its story shows where it stands now
  useEffect(() => { setViewed(null); }, [current]);
  const shown = viewed ?? current;
  const bar = steps.map((s) => (s.step === current && stopped ? { ...s, status: "rejected" } : s));
  const story = info[shown];
  return (
    <Box data-testid={testId} data-step={current} data-viewed={shown}>
      <StatusFlowStepper steps={bar} currentStep={current} currentStatus="open" onStepClick={(st) => setViewed(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewed} />
      {story && (
        <Box mt={3} p={3} bg="bg.subtle" borderRadius="md" data-testid={`${testId}-info`}>
          <Text fontSize="xs" fontWeight="semibold" color="fg.subtle" textTransform="uppercase" mb={2}>{steps.find((s) => s.step === shown)?.label}</Text>
          {story}
        </Box>
      )}
    </Box>
  );
}
