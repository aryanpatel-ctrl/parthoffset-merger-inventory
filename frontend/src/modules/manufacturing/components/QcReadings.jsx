import { Box, Flex, Grid, Input, Select, Text } from "@chakra-ui/react";
import { IndicatorPill } from "../../../shared/erp";
import { judgeRow } from "./qcRules";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const PILL = { pass: ["Pass", "green"], fail: ["Fail", "red"], na: ["Not applicable", "gray"], todo: ["Not checked", "orange"] };

/**
 * A check's readings (ERPNext: the Quality Inspection's readings table): each parameter with what it asks; a number's
 * readings (3 boxes, more as they fill, 10 at most), a text's value, or pass / fail / not applicable by hand; its result
 * as it will be judged. `rows` are the form's check rows; `onChange` gets them back changed
 */
export default function QcReadings({ rows, onChange, testId }) {
  const set = (i, patch) => onChange(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  return (
    <Box data-testid={testId} border="1px solid" borderColor="border.default" borderRadius="md">
      {rows.map((r, i) => {
        // A check by hand starts unmarked (owner 2026-11-26): never a Pass nobody gave
        const result = r.manual && !r.result ? "todo" : judgeRow(r);
        const readings = r.readings ?? [];
        const boxes = Math.min(10, Math.max(3, readings.filter((x) => x !== "").length + 1));
        return (
          <Grid key={r.parameter} templateColumns={{ base: "1fr", md: "14rem 1fr 7rem" }} gap={3} px={3} py={2.5} borderTop={i ? "1px solid" : undefined} borderColor="border.default" alignItems="center" data-testid={`reading-${i + 1}`}>
            <Box>
              <Text fontSize="sm" fontWeight="medium">{r.parameter}</Text>
              <Text fontSize="xs" color="fg.subtle">{r.spec}</Text>
            </Box>
            <Flex gap={2} wrap="wrap">
              {r.manual ? (
                <Select {...field} w="11rem" value={r.result || ""} placeholder="Choose" onChange={(e) => set(i, { result: e.target.value || null })} aria-label={`Result: ${r.parameter}`}>
                  <option value="pass">Pass</option><option value="fail">Fail</option><option value="na">Not applicable</option>
                </Select>
              ) : r.numeric ? Array.from({ length: boxes }, (_, k) => (
                <Input key={k} type="number" {...field} w="5.5rem" value={readings[k] ?? ""} aria-label={`${r.parameter} reading ${k + 1}`}
                  onChange={(e) => { const next = [...readings]; next[k] = e.target.value; set(i, { readings: next }); }} />
              )) : (
                <Input {...field} maxW="16rem" value={r.value ?? ""} onChange={(e) => set(i, { value: e.target.value })} aria-label={`${r.parameter} reading`} placeholder={r.expected ?? ""} />
              )}
              <Input {...field} flex="1" minW="8rem" value={r.note ?? ""} onChange={(e) => set(i, { note: e.target.value })} aria-label={`Note: ${r.parameter}`} placeholder="Note" />
            </Flex>
            <Box textAlign={{ md: "right" }}><IndicatorPill label={PILL[result][0]} color={PILL[result][1]} /></Box>
          </Grid>
        );
      })}
    </Box>
  );
}
