import { useEffect, useState } from "react";
import { Box, HStack, Spinner, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import InkResult from "./InkResult";

const SIDES = [
  { side: "front", label: "Front", field: "frontInkReading" },
  { side: "back", label: "Back", field: "backInkReading" },
];

const PROCESS = { Cyan: "c", Magenta: "m", Yellow: "y", Black: "k" };
const COLOUR_NAMES = { c: "Cyan", m: "Magenta", y: "Yellow", k: "Black" };

/**
 * Where the PDF's plates and the SOBs' colours differ, in words (owner 2026-11-05: a PDF with a Pantone on a four-colour SOB
 * means wrong plates and wrong ink). Only sides the SOBs say something about: a plate with no ink on it does not count
 */
export const inkDiffers = (plan, rows) => {
  const out = [];
  for (const { side, label } of SIDES) {
    const plates = (plan?.rows || []).filter((r) => r.side === side && Number(r.coveragePct) > 0);
    if (!plates.length) continue;
    const asked = (rows || []).map((r) => r?.[side === "front" ? "printingFrontSide" : "printingBackSide"]?.colors).filter(Boolean);
    if (!asked.length) continue;
    const sobs = [...new Set((rows || []).map((r) => r?.sobNo).filter(Boolean))].join(", ") || "the SOB";
    const wanted = (k) => asked.some((c) => c[k] === true);
    const extra = plates.filter((p) => (PROCESS[p.plate] ? !wanted(PROCESS[p.plate]) : !wanted("pantone"))).map((p) => p.plate);
    const missing = Object.keys(COLOUR_NAMES).filter((k) => wanted(k) && !plates.some((p) => PROCESS[p.plate] === k)).map((k) => COLOUR_NAMES[k]);
    if (wanted("pantone") && !plates.some((p) => !PROCESS[p.plate])) missing.push("a Pantone");
    if (extra.length) out.push(`${label}: the PDF prints ${extra.join(", ")}, which ${sobs} does not ask for`);
    if (missing.length) out.push(`${label}: ${sobs} asks for ${missing.join(", ")}, which the PDF does not print`);
  }
  return out;
};

/**
 * The ink calculator's result on a Job Sheet (owner 2026-11-04), beside the images: the job's PDF goes in on Front or Back
 * (the form reads and saves it) and the Kg of each plate shows here for the sheets and paper on the form. The reading is
 * saved with the sheet; the Job Card and its MR ask these Kg. The server works out the Kg: nothing is calculated here.
 */
export default function InkCalculatorPanel({ readings, busy, errors, sheets, wastage, quality, paperItemId, plantId, pantones, rows }) {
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

      {plan && inkDiffers(plan, rows).map((line) => (
        <Text key={line} fontSize="xs" fontWeight="600" color="orange.700" bg="orange.50" px={2} py={1} borderRadius="sm" mt={1} data-testid="ink-sob-differs">{line}. Check before the plates are made.</Text>
      ))}

      {plan && <InkResult plan={plan} />}
    </Box>
  );
}
