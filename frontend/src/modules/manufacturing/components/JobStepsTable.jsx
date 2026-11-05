import { Box, Button, HStack, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiArrowDown, FiArrowUp } from "react-icons/fi";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { getTodayForInput } from "../../../utils/dateHelpers";
import DayInput from "./DayInput";
import { timeText } from "./floorWords";

const sideWords = (op) => [op.side, (op.passNo || op.pass) > 1 ? `pass ${op.passNo || op.pass}` : ""].filter(Boolean).join(", ");
const timeOf = (op) => ([op.setupMinutes, op.runMinutes].every((m) => m === null || m === undefined) ? "-" : timeText((Number(op.setupMinutes) || 0) + (Number(op.runMinutes) || 0)));
const quantity = (n, unit) => `${formatNumber(n)} ${unit}`;

/**
 * A job's steps: as they would run before release; once released, each with its machine, day and shift, and its place in
 * the order. A step that has started, or a reader, sees the same table without the controls.
 */
export default function JobStepsTable({ rows, released, planning, options, moving, busy, onChange, onMoveStep, onMachine }) {
  const machinesFor = (op) => options.machines.filter((m) => m._id === op.machineId
    || (m.status === 1 && m.operationKinds.includes(op.operation) && (!m.outside || op.mayRunOutside)));
  const editable = (op) => planning && op.status === "planned";

  return (
    <Box overflowX="auto">
      <Table size="sm" data-testid="job-steps">
        <Thead>
          <Tr>
            <Th w="32px">#</Th><Th>Step</Th><Th>Machine</Th>
            <Th isNumeric>In</Th><Th isNumeric>Waste allowed</Th><Th isNumeric>Out</Th><Th isNumeric>Time</Th>
            {released && <><Th>Day</Th><Th>Shift</Th></>}
            {planning && <Th w="64px">Order</Th>}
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
              <Td minW="170px">
                {editable(op) ? (
                  <Select
                    size="xs" aria-label={`Machine for step ${op.liveSeq}`} isDisabled={busy}
                    value={moving?.op._id === op._id ? moving.machineId : op.machineId}
                    onChange={(e) => onMachine(op, e.target.value)}
                  >
                    {machinesFor(op).map((m) => <option key={m._id} value={m._id}>{m.name}{m.outside ? " (outside)" : ""}</option>)}
                  </Select>
                ) : op.machineName || (op.outside ? "Outside" : "-")}
                {op.baselineMachineId && op.baselineMachineId !== op.machineId && <Text fontSize="2xs" color="indicator.orange.fg">Changed after release</Text>}
              </Td>
              <Td isNumeric whiteSpace="nowrap">{quantity(op.plannedIn, op.unitIn)}</Td>
              <Td isNumeric>{formatNumber(op.allowance) || 0}</Td>
              <Td isNumeric whiteSpace="nowrap">{quantity(op.plannedOut, op.unitOut)}</Td>
              <Td isNumeric whiteSpace="nowrap">{timeOf(op)}</Td>
              {released && (
                <>
                  <Td>
                    {editable(op) ? (
                      <DayInput label={`Day for step ${op.liveSeq}`} min={getTodayForInput()} isDisabled={busy} value={op.plannedDay} onCommit={(plannedDay) => onChange(op, { plannedDay })} />
                    ) : op.plannedDay ? formatDate(op.plannedDay) : "-"}
                  </Td>
                  <Td minW="100px">
                    {editable(op) ? (
                      <Select
                        size="xs" aria-label={`Shift for step ${op.liveSeq}`} placeholder="Any" isDisabled={busy || !op.plannedDay}
                        value={op.plannedShiftId ?? ""} onChange={(e) => onChange(op, { plannedShiftId: e.target.value || null })}
                      >
                        {op.plannedShiftId && !options.shifts.some((s) => s._id === op.plannedShiftId) && <option value={op.plannedShiftId}>{op.shiftName}</option>}
                        {options.shifts.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
                      </Select>
                    ) : op.shiftName ?? "-"}
                  </Td>
                </>
              )}
              {planning && (
                <Td whiteSpace="nowrap">
                  <HStack spacing={0}>
                    <Button size="xs" variant="ghost" px={1} minW="24px" aria-label={`Move step ${op.liveSeq} up`} isDisabled={busy || index === 0 || !editable(op)} onClick={() => onMoveStep(index, -1)}><FiArrowUp /></Button>
                    <Button size="xs" variant="ghost" px={1} minW="24px" aria-label={`Move step ${op.liveSeq} down`} isDisabled={busy || index === rows.length - 1 || !editable(op)} onClick={() => onMoveStep(index, 1)}><FiArrowDown /></Button>
                  </HStack>
                </Td>
              )}
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}
