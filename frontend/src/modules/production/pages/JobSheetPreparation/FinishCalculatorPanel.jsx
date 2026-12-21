import { useEffect, useState } from "react";
import { Box, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { FinishWorking } from "../../components/MaterialWorking";

/**
 * The coating and lamination calculator on a Job Sheet (owner 2026-12-14: "show all the calculation, coating,
 * lamination like the others"), beside the ink's: what its SOBs' coatings and laminations ask for the sheets, paper and
 * cut on the form, each with its working (Master › Coating & Lamination's figures). The server works it out; nothing saved
 */
export default function FinishCalculatorPanel({ sheets, wastage, paperItemId, paperCut, plantId, readings, rows }) {
  const [plan, setPlan] = useState(null);
  const [problem, setProblem] = useState(null);
  const sobNos = [...new Set((rows || []).map((r) => r?.sobNo).filter(Boolean))];
  const frontId = readings?.frontInkReading?._id || null;
  const backId = readings?.backInkReading?._id || null;
  useEffect(() => {
    if (!paperItemId || !sobNos.length || !(Number(sheets) > 0)) { setPlan(null); return undefined; }
    let live = true;
    const wait = setTimeout(async () => {
      try {
        const res = await apiClient.post("/job-sheet-preparation/finish-calculate", {
          sobNos, sheets: Number(sheets) || 0, wastage: Number(wastage) || 0, paperItemId, paperCut: Number(paperCut) || 1, plantId: plantId || undefined,
          frontInkReading: frontId, backInkReading: backId,
        });
        if (live) { setPlan(res?.data ?? null); setProblem(null); }
      } catch (err) {
        if (live) setProblem(err?.message || "The coating and lamination could not be worked out");
      }
    }, 300);
    return () => { live = false; clearTimeout(wait); };
  }, [sobNos.join(), sheets, wastage, paperItemId, paperCut, plantId, frontId, backId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nothing to say for a job with no coating or lamination
  if (!problem && !(plan?.rows ?? []).length && !(plan?.notes ?? []).length) return null;
  return (
    <Box flex="1" minW={0} w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} data-testid="finish-calculator">
      <Text fontSize="sm" fontWeight="600" mb={1}>Coating and lamination calculator</Text>
      {plan?.sheetSqm ? <Text fontSize="xs" color="gray.600" mb={1}>{`A printing sheet: ${plan.sheetSqm} m² (the paper ÷ its cut), ${plan.uncoated ? "uncoated" : "coated"} board`}</Text> : null}
      {problem && <Text fontSize="xs" color="red.600">{problem}</Text>}
      {plan && <FinishWorking finish={plan} testId="finish-calculator-result" />}
    </Box>
  );
}
