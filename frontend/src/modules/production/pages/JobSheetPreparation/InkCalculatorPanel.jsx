import { useEffect, useState } from "react";
import { Box, HStack, Spinner, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import InkResult from "./InkResult";

const SIDES = [
  { side: "front", label: "Front", field: "frontInkReading" },
  { side: "back", label: "Back", field: "backInkReading" },
];

/**
 * The ink calculator's result on a Job Sheet (owner 2026-11-04), beside the images: the job's PDF goes in on Front or Back
 * (the form reads and saves it) and the Kg of each plate shows here for the sheets and paper on the form. The reading is
 * saved with the sheet; the Job Card and its MR ask these Kg. The server works out the Kg: nothing is calculated here.
 */
export default function InkCalculatorPanel({ readings, busy, errors, sheets, wastage, quality, paperItemId, plantId, pantones }) {
  const [planError, setPlanError] = useState(null);
  const [plan, setPlan] = useState(null);
  const front = readings.frontInkReading;
  const back = readings.backInkReading;
  const frontId = front?._id;
  const backId = back?._id;

  useEffect(() => {
    if (!frontId && !backId) { setPlan(null); return undefined; }
    let live = true;
    const wait = setTimeout(async () => {
      try {
        const res = await apiClient.post("/job-sheet-preparation/ink-calculate", {
          frontInkReading: frontId || null, backInkReading: backId || null, sheets: Number(sheets) || 0, wastage: Number(wastage) || 0,
          quality: quality || null, paperItemId: paperItemId || null, plantId: plantId || undefined, pantones: pantones || [],
        });
        if (live) { setPlan(res?.data ?? null); setPlanError(null); }
      } catch (err) {
        if (live) setPlanError(err?.message || "The ink could not be worked out");
      }
    }, 250);
    return () => { live = false; clearTimeout(wait); };
  }, [frontId, backId, sheets, wastage, quality, paperItemId, plantId, (pantones || []).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  // Nothing to say until a PDF is being read, has been read, or was refused
  if (!frontId && !backId && !busy?.front && !busy?.back && !errors?.front && !errors?.back) return null;

  return (
    <Box flex="1" minW={0} w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} data-testid="ink-calculator">
      <Text fontSize="sm" fontWeight="600" mb={1}>Ink calculator</Text>

      {SIDES.map(({ side, label, field }) => (
        <Box key={side}>
          {busy?.[side] && <HStack spacing={2} mt={1}><Spinner size="xs" /><Text fontSize="xs">Reading the {side} side…</Text></HStack>}
          {errors?.[side] && <Text fontSize="xs" color="red.600" mt={1} data-testid={`ink-${side}-error`}>{errors[side]}</Text>}
          {readings[field]?.fileName && <Text fontSize="xs" color="gray.600" mt={1}>{label}: {readings[field].fileName}</Text>}
        </Box>
      ))}

      {planError && <Text fontSize="xs" color="red.600" mt={1}>{planError}</Text>}

      {plan && <InkResult plan={plan} />}
    </Box>
  );
}
