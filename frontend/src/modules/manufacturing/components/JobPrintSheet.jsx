import { Box, Heading, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { timeText } from "./floorWords";

/** The job's steps on paper, for the floor: hidden on the screen, the only thing that prints from a job's page */
export default function JobPrintSheet({ job, steps }) {
  return (
    <Box className="print-content" display="none" sx={{ "@media print": { display: "block" } }} data-testid="job-print-sheet">
      <Heading size="md">{job.number}</Heading>
      <Text fontSize="sm">{[...new Set(job.rows.map((r) => r.client))].join(", ")}</Text>
      <Text fontSize="sm" mb={2}>{formatNumber(job.sheets)} sheets · {job.paper} · Delivery {job.deliveryDate ? formatDate(job.deliveryDate) : "-"}</Text>
      <Table size="sm">
        <Thead><Tr><Th>#</Th><Th>Step</Th><Th>Machine</Th><Th>Day</Th><Th>Shift</Th><Th isNumeric>In</Th><Th isNumeric>Out</Th><Th isNumeric>Time</Th></Tr></Thead>
        <Tbody>
          {steps.map((s) => (
            <Tr key={s._id}>
              <Td>{s.liveSeq}</Td>
              <Td>{s.label}{s.side ? ` (${s.side})` : ""}{s.sobNumber ? ` ${s.sobNumber}` : ""}</Td>
              <Td>{s.machineName ?? "-"}</Td>
              <Td>{s.plannedDay ? formatDate(s.plannedDay) : "-"}</Td>
              <Td>{s.shiftName ?? "-"}</Td>
              <Td isNumeric>{formatNumber(s.plannedIn)} {s.unitIn}</Td>
              <Td isNumeric>{formatNumber(s.plannedOut)} {s.unitOut}</Td>
              <Td isNumeric>{timeText((Number(s.setupMinutes) || 0) + (Number(s.runMinutes) || 0))}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}
