import { useEffect, useState } from "react";
import { Box, Flex, Input, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { CustomButton } from "../../../../shared/components/forms";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };

/**
 * A machine's Working Hours (ERPNext: the Workstation's Working Hours table): Start Time and End Time rows (one ending
 * before it starts runs past midnight), none over another; none at all: it works its plant's shifts. Saved on their
 * own (Machine Planning's rights: read with jobcardgenerate_read, saved with jobcardgenerate_update)
 */
export default function MachineWorkingHours({ machineId, isReadOnly }) {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayRead = hasPermission("jobcardgenerate_read");
  const mayEdit = !isReadOnly && hasPermission("jobcardgenerate_update");
  const [rows, setRows] = useState(null);
  const [saving, setSaving] = useState(false);
  const load = () => apiClient.get(`/machine-planning/machines/${machineId}/hours`)
    .then((res) => setRows((res?.data?.hours || []).map((h) => ({ startsAt: h.startsAt, endsAt: h.endsAt }))))
    .catch(() => setRows([]));
  useEffect(() => { if (machineId && mayRead) load(); }, [machineId, mayRead]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!machineId || !mayRead) return null;
  if (rows === null) return null;
  const setRow = (i, key, value) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, [key]: value } : r)));
  const save = async () => {
    setSaving(true);
    try {
      const res = await apiClient.post(`/machine-planning/machines/${machineId}/hours`, { hours: rows.filter((r) => r.startsAt || r.endsAt) });
      showSuccess("Working Hours saved", res?.message || "Saved");
      await load();
    } catch (err) {
      showError("Working Hours not saved", err.response?.data?.message || err.message || "Could not save the working hours");
    } finally {
      setSaving(false);
    }
  };
  return (
    <Box w="100%" mt={4} data-testid="machine-working-hours">
      <Flex justify="space-between" align="center" mb={2}>
        <Text fontSize="sm" fontWeight="600">Working Hours</Text>
        <Text fontSize="xs" color="gray.600">{rows.length ? "Capacity planning books it only in these hours" : "None: it works its plant's shifts"}</Text>
      </Flex>
      {rows.length > 0 && (
        <Table size="sm" variant="simple">
          <Thead><Tr><Th isNumeric>No.</Th><Th>Start Time</Th><Th>End Time</Th>{mayEdit && <Th />}</Tr></Thead>
          <Tbody>
            {rows.map((r, i) => (
              <Tr key={i}>
                <Td isNumeric>{i + 1}</Td>
                <Td><Input size="sm" type="time" aria-label={`Row ${i + 1} start time`} value={r.startsAt} isReadOnly={!mayEdit} onChange={(e) => setRow(i, "startsAt", e.target.value)} /></Td>
                <Td><Input size="sm" type="time" aria-label={`Row ${i + 1} end time`} value={r.endsAt} isReadOnly={!mayEdit} onChange={(e) => setRow(i, "endsAt", e.target.value)} /></Td>
                {mayEdit && <Td><CustomButton variant="outline" style={small} onClick={() => setRows((rs) => rs.filter((_, n) => n !== i))}>Remove</CustomButton></Td>}
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
      {mayEdit && (
        <Flex gap={2} mt={2}>
          <CustomButton variant="outline" style={small} isDisabled={rows.length >= 6} onClick={() => setRows((rs) => [...rs, { startsAt: "", endsAt: "" }])}>Add Row</CustomButton>
          <CustomButton style={main} onClick={save} isLoading={saving}>Save Working Hours</CustomButton>
        </Flex>
      )}
    </Box>
  );
}
