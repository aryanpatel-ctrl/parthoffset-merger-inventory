import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import InkResult from "../pages/JobSheetPreparation/InkResult";

const kg = (n) => Number(n || 0).toFixed(3);
/** An ink line's working, each side's part ending in ÷ 1000, its m² the inked area of a sheet */
const inkHow = (how) => String(how).split("; ").map((x) => (/÷ 1000|Kg/.test(x) ? x : `${x.replace(/ m² ×/, " m² inked ×")} ÷ 1000`)).join("; ");
const num = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 4 });
const head = { fontSize: "xs", fontWeight: "700", textTransform: "uppercase", color: "gray.600", mt: 4, mb: 1 };
const cell = { px: 2, fontSize: "xs", verticalAlign: "top" };

/**
 * How each calculated material of a job is worked out (owner 2026-12-14: "show all the calculation, coating, lamination
 * like the others"): its paper, its inks, its coatings and laminations, each with its figures and its working, the same
 * figures its MR asks. The server works everything out: nothing is calculated here
 */
export function FinishWorking({ finish, testId = "finish-working" }) {
  const rows = finish?.rows ?? [];
  const lines = finish?.lines ?? [];
  if (!rows.length && !(finish?.notes ?? []).length) return null;
  const nameOf = (l) => l.itemName || rows.find((r) => r.itemId === l.itemId)?.itemName || "Item";
  return (
    <Box data-testid={testId}>
      {rows.length > 0 && (
        <Box overflowX="auto">
          <Table size="sm">
            <Thead><Tr><Th px={2}>Material</Th><Th px={2}>For</Th><Th px={2}>Working</Th><Th px={2} isNumeric>Kg</Th></Tr></Thead>
            <Tbody>
              {rows.map((r, i) => (
                <Tr key={`${r.side}-${r.option}-${r.standard}-${r.what}-${i}`}>
                  <Td {...cell}><Text fontWeight="600">{r.standard}{r.what === "glue" ? " (wet glue)" : ""}</Text><Text color="gray.600">{r.itemName || "No stock item set"}</Text></Td>
                  <Td {...cell} textTransform="capitalize">{`${r.option}, ${r.side}`}</Td>
                  <Td {...cell}>{r.how}</Td>
                  <Td {...cell} isNumeric>{kg(r.kg)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      )}
      {lines.length > 0 && (
        <Box mt={2}>
          <Text fontSize="xs" fontWeight="600">Asked on the MR (with the setup or dead-load once for the job)</Text>
          {lines.map((l) => (
            <Text key={l.itemId || nameOf(l)} fontSize="xs" mt={1} data-testid="finish-line">
              <Text as="span" fontWeight="600">{`${nameOf(l)}: ${kg(l.quantity)} Kg`}</Text>
              {(l.how || l.specification) ? <Text as="span" color="gray.600">{` = ${(l.how || l.specification).split("; ").map((x) => x.replace(/^[^:]*\): /, "")).join(" ")}`}</Text> : null}
            </Text>
          ))}
        </Box>
      )}
      {(finish?.notes ?? []).map((n) => <Text key={n} fontSize="xs" color="gray.600" mt={1}>{n}</Text>)}
    </Box>
  );
}

export default function MaterialWorking({ working }) {
  if (!working) return null;
  const p = working.paper;
  const ink = working.ink ?? {};
  const finish = working.finish ?? {};
  return (
    <Box data-testid="material-working">
      <Text {...head} mt={0}>Paper</Text>
      <Text fontSize="sm" data-testid="working-paper">
        {`${num(p.printingSheets)} sheets${p.extraSheets ? ` + ${num(p.extraSheets)} extra` : ""} = ${num(p.sheets)} printing sheets ÷ cut ${p.cut} = `}
        <Text as="span" fontWeight="600">{`${num(p.paperSheets)} sheets`}</Text>{` of ${p.itemName}`}
      </Text>
      {p.sheetSqm ? <Text fontSize="xs" color="gray.600">{`A printing sheet: ${p.widthIn} × ${p.lengthIn} in ÷ ${p.cut} = ${num(p.sheetSqm)} m²`}</Text> : null}

      <Text {...head}>Ink</Text>
      {ink.read ? <InkResult plan={{ ...ink.read, sheets: p.sheets, sidesRead: [...new Set((ink.read.rows ?? []).map((r) => r.side))], skipped: [] }} /> : null}
      {(ink.lines ?? []).length > 0 && <Text fontSize="xs" fontWeight="600" mt={2}>Asked on the MR</Text>}
      {(ink.lines ?? []).map((l) => (
        <Text key={l.itemName} fontSize="xs" mt={1} data-testid="ink-line"><Text as="span" fontWeight="600">{`${l.itemName}: ${kg(l.quantity)} Kg`}</Text>{l.how ? <Text as="span" color="gray.600">{` = ${inkHow(l.how)}${l.estimated ? " (estimated: no PDF read)" : ""}`}</Text> : null}</Text>
      ))}
      {!ink.read && !(ink.lines ?? []).length && <Text fontSize="xs" color="gray.600">No ink worked out: no PDF read and no colours on its SOB.</Text>}
      {(ink.notes ?? []).map((n) => <Text key={n} fontSize="xs" color="gray.600" mt={1}>{n}</Text>)}

      <Text {...head}>Coating and lamination</Text>
      {(finish.rows ?? []).length || (finish.notes ?? []).length
        ? <FinishWorking finish={finish} />
        : <Text fontSize="xs" color="gray.600">No coating or lamination on its SOB.</Text>}
      {finish.uncoated !== null && finish.uncoated !== undefined && (finish.rows ?? []).length > 0 && (
        <Text fontSize="xs" color="gray.600" mt={1}>{`Its paper counts as ${finish.uncoated ? "uncoated" : "coated"} board. Figures from Master › Coating & Lamination.`}</Text>
      )}
    </Box>
  );
}
