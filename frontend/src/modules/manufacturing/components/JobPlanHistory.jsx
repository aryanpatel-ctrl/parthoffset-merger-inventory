import { Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FieldSection } from "../../../shared/doc";
import { formatDateTime } from "../../../shared/doc/format.js";

const words = (v) => (Array.isArray(v) ? v.join(", ") : v === null || v === undefined || v === "" ? "none" : String(v).replace(/_/g, " "));

const SHOWN = 500;

/** Who released, held, resumed and unreleased the job: what it was, what it became, and why. Past what is shown, it says so */
export default function JobPlanHistory({ history }) {
  return (
    <FieldSection data-testid="plan-history">
      {history.length >= SHOWN && <Text fontSize="xs" color="fg.subtle" mb={2}>The latest {SHOWN} changes. Older ones are kept in Audit Logs.</Text>}
      {history.length === 0 ? <Text fontSize="sm" color="fg.subtle">Nothing has happened to this job yet.</Text> : (
        <Table size="sm">
          <Thead><Tr><Th w="170px">When</Th><Th w="130px">Who</Th><Th>What changed</Th><Th>Why</Th></Tr></Thead>
          <Tbody>
            {history.map((h) => (
              <Tr key={`${h.at}-${h.changes[0]?.field}`}>
                <Td whiteSpace="nowrap">{formatDateTime(h.at)}</Td>
                <Td>{h.by || "System"}</Td>
                <Td color="fg.default">
                  {h.changes.map((c) => <Text key={c.field}>{c.field === "status" ? "Status" : c.field}: {words(c.from)} → {words(c.to)}</Text>)}
                </Td>
                <Td>{h.reason || "-"}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
    </FieldSection>
  );
}
