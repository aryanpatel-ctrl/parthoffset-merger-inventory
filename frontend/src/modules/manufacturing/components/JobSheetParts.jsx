import { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Box, Tag, Text } from "@chakra-ui/react";
import SharedStatusTabs, { TONE_COLOURS } from "../../../shared/list/StatusTabs";
import StatusFlowStepper from "../../inventory/components/StatusFlowStepper";
import { registryOf } from "../../../shared/doc/statusRegistry";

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
  // The one status tab strip (shared/list/StatusTabs), in this list's filled look
  return (
    <SharedStatusTabs look="light" value={tab} onChange={onTab} testId={testId} flexWrap="nowrap"
      tabs={Object.entries(tabs).map(([key, t]) => ({ key, label: t.label, color: t.color }))} />
  );
}

/**
 * A list's tabs from the status registry (shared/doc/statusRegistry): "All" first, then one tab per status in `order`,
 * each in the words and colour its document page's pill uses; "All" holds `all` (default: every status of the order)
 */
export function registryTabs(docType, order, all = order) {
  const states = registryOf(docType)?.states ?? {};
  return {
    all: { label: "All", color: "#275B9B", statuses: all },
    ...Object.fromEntries(order.map((s) => [s, { label: states[s]?.label ?? String(s).replace(/_/g, " "), color: TONE_COLOURS[states[s]?.color] ?? "#6c757d", statuses: [s] }])),
  };
}

/** A status as a solid badge in its tab's colour (a status with no tab of its own: gray, its words) */
export function StatusBadge({ tabs, status, label }) {
  const t = tabs[status] ?? { label: label ?? String(status ?? "").replace(/_/g, " "), color: "#6c757d" };
  return (
    // As the Art Work list's status (owner 2026-12-21): a small solid tag in its colour, white words
    <Tag size="sm" variant="solid" bg={t.color} color="white" whiteSpace="nowrap" data-status={status}>
      {label ?? t.label}
    </Tag>
  );
}

/** The document's page opened to act on it: its /edit/ address (its plain address reads only) */
export const useEditing = () => useLocation().pathname.includes("/edit/");

/**
 * The document's own steps (StatusFlowStepper, as the MR and Work Order pages): `steps` [{ step, label }], `current` the
 * step it stands at, `info` { [step]: node } each step's story. A step reached opens its story under the bar; a step not
 * reached does not open. `stopped`: the current step drawn red (on hold, stopped). `done`: the document went through
 * its last step: every step is drawn done, none "current" (ERP deep dive 2026-12-22: a submitted receipt read
 * "Inspected ← Current"); its status pill says where it is
 */
export function DocSteps({ steps, current, info = {}, testId = "doc-steps", stopped = false, done = false }) {
  const [viewed, setViewed] = useState(null);
  // A step reached or undone: its story shows where it stands now
  useEffect(() => { setViewed(null); }, [current]);
  const shown = viewed ?? current;
  const bar = steps.map((s) => (s.step === current && stopped ? { ...s, status: "rejected" } : s));
  const story = info[shown];
  return (
    <Box data-testid={testId} data-step={current} data-viewed={shown}>
      <StatusFlowStepper steps={bar} currentStep={done && !stopped ? steps.length + 1 : current} currentStatus="open" onStepClick={(st) => setViewed(st.step)} isStepClickable={(n) => n <= current} activeViewStep={viewed} />
      {story && (
        <Box mt={3} p={3} bg="bg.subtle" borderRadius="md" data-testid={`${testId}-info`}>
          <Text fontSize="xs" fontWeight="semibold" color="#4C585B" mb={2}>{steps.find((s) => s.step === shown)?.label}</Text>
          {story}
        </Box>
      )}
    </Box>
  );
}
