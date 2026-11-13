import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { formatNumber } from "../../../shared/doc/format.js";
import { timeText } from "./floorWords";

const sideWords = (op) => [op.side, (op.passNo || op.pass) > 1 ? `pass ${op.passNo || op.pass}` : ""].filter(Boolean).join(", ");
const timeOf = (op) => ([op.setupMinutes, op.runMinutes].every((m) => m === null || m === undefined) ? "-" : timeText((Number(op.setupMinutes) || 0) + (Number(op.runMinutes) || 0)));
const quantity = (n, unit) => `${formatNumber(n)} ${unit}`;

/** A job's steps, read only: as they would run before release; once released, as Release made them, each on its machine */
export default function JobStepsTable({ rows }) {
  return (
    <Box overflowX="auto">
      <Table size="sm" data-testid="job-steps">
        <Thead>
          <Tr>
            <Th w="32px">#</Th><Th>Step</Th><Th>Machine</Th>
            <Th isNumeric>In</Th><Th isNumeric>Waste allowed</Th><Th isNumeric>Out</Th><Th isNumeric>Time</Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.map((op, index) => (
            <Tr key={op._id || `${op.seq}-${index}`}>
              <Td>{op.liveSeq ?? op.seq}</Td>
              <Td color="fg.default">
                {op.label}{sideWords(op) ? <Text as="span" color="fg.subtle" textTransform="capitalize"> {sideWords(op)}</Text> : null}
                {op.sobNumber && <Text fontSize="2xs" color="fg.subtle">{op.sobNumber}</Text>}
              </Td>
              <Td minW="170px">{op.machineName || (op.outside ? "Outside" : "-")}</Td>
              <Td isNumeric whiteSpace="nowrap">{quantity(op.plannedIn, op.unitIn)}</Td>
              <Td isNumeric>{formatNumber(op.allowance) || 0}</Td>
              <Td isNumeric whiteSpace="nowrap">{quantity(op.plannedOut, op.unitOut)}</Td>
              <Td isNumeric whiteSpace="nowrap">{timeOf(op)}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}
