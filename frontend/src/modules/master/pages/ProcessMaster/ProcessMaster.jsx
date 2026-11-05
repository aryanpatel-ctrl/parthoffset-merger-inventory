/**
 * The Process Master (owner 2026-11-05): one row per process, the one place that says which machines run it, whether it
 * is outsourced and to which job workers, and where it normally runs. Each row saves on its own.
 */
import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, Button, Checkbox, Flex, Select, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr, useToast } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { CustomMultiSelect } from "../../../../shared/components/forms";
import { usePermission } from "../../../../hooks/usePermission";

const atOf = (a) => `${a?.kind || "factory"}:${a?.id || ""}`;
const stateOf = (r) => ({
  machineIds: r.machines.map((m) => m._id || m.id), outsource: r.outsource, jobWorkerIds: r.jobWorkers.map((v) => v._id || v.id), normallyAt: atOf(r.normallyAt),
});

function ProcessRow({ row, options, canEdit, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(() => stateOf(row));
  const [busy, setBusy] = useState(false);
  useEffect(() => setForm(stateOf(row)), [row]);

  const isPress = row.code === "printing";
  const nameOf = (list, id) => list.find((x) => (x._id || x.id) === id)?.name || "";
  const places = [
    ...form.machineIds.map((id) => ({ value: `machine:${id}`, label: nameOf(options.machines, id) })),
    ...form.jobWorkerIds.map((id) => ({ value: `jobWorker:${id}`, label: `${nameOf(options.vendors, id)} (outside)` })),
    ...(form.machineIds.length ? [] : [{ value: "factory:", label: "In the factory" }]),
  ];
  const normallyAt = places.some((p) => p.value === form.normallyAt) ? form.normallyAt : places[0]?.value || "factory:";
  const changed = JSON.stringify({ ...form, normallyAt: isPress ? "" : normallyAt }) !== JSON.stringify({ ...stateOf(row), normallyAt: isPress ? "" : stateOf(row).normallyAt });
  const noWorker = form.outsource && !form.jobWorkerIds.length;

  const save = async () => {
    setBusy(true);
    try {
      const [kind, id] = (isPress ? "job:" : normallyAt).split(":");
      const res = await apiClient.put(`/process-master/${row.code}`, {
        machineIds: form.machineIds, jobWorkerIds: form.outsource ? form.jobWorkerIds : [], normallyAt: { kind, id: id || null },
      });
      onSaved(res?.data?.data || res?.data);
    } catch (error) {
      toast({ title: `${row.label} not saved`, description: error?.message, status: "error", duration: 7000, isClosable: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Tr data-testid={`process-${row.code}`}>
      <Td fontWeight="medium" whiteSpace="nowrap">{row.label}</Td>
      <Td minW="240px">
        <CustomMultiSelect
          placeholder="By hand (no machine)"
          value={form.machineIds}
          options={options.machines.map((m) => ({ value: m._id || m.id, label: m.name }))}
          isReadOnly={!canEdit}
          hideSelectAll
          onChange={(v) => setForm((f) => ({ ...f, machineIds: Array.isArray(v) ? v.filter(Boolean) : [] }))}
        />
      </Td>
      <Td textAlign="center">
        <Checkbox
          aria-label={`Outsource ${row.label}`}
          isChecked={form.outsource}
          isDisabled={!canEdit}
          onChange={(e) => setForm((f) => ({ ...f, outsource: e.target.checked, jobWorkerIds: e.target.checked ? f.jobWorkerIds : [] }))}
        />
      </Td>
      <Td minW="280px">
        {form.outsource ? (
          <CustomMultiSelect
            placeholder="Select Job Workers"
            value={form.jobWorkerIds}
            options={options.vendors.map((v) => ({ value: v._id || v.id, label: v.name }))}
            isReadOnly={!canEdit}
            hideSelectAll
            onChange={(v) => setForm((f) => ({ ...f, jobWorkerIds: Array.isArray(v) ? v.filter(Boolean) : [] }))}
          />
        ) : <Text fontSize="xs" color="fg.subtle">-</Text>}
      </Td>
      <Td minW="210px">
        {isPress ? <Text fontSize="xs" color="fg.subtle">Chosen per job</Text> : (
          <Select
            size="xs"
            aria-label={`${row.label} normally done at`}
            value={normallyAt}
            isDisabled={!canEdit || places.length < 2}
            onChange={(e) => setForm((f) => ({ ...f, normallyAt: e.target.value }))}
          >
            {places.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        )}
      </Td>
      <Td w="84px">
        {canEdit && changed && <Button size="xs" colorScheme="blue" isLoading={busy} isDisabled={noWorker} onClick={save}>Save</Button>}
      </Td>
    </Tr>
  );
}

export default function ProcessMaster() {
  const toast = useToast();
  const { hasPermission } = usePermission();
  const [data, setData] = useState(null);
  const canEdit = hasPermission("machine_update");

  useEffect(() => {
    apiClient.get("/process-master").then((res) => setData(res?.data?.data || res?.data))
      .catch((error) => toast({ title: "Processes not loaded", description: error?.message, status: "error", duration: 7000, isClosable: true }));
  }, [toast]);

  return (
    <Box p={4} bg="bg.surface" borderRadius="md">
      <Helmet><title>Process Master | Parthoffset</title></Helmet>
      <Flex align="baseline" justify="space-between" mb={3}>
        <Text fontSize="sm" color="fg.subtle">Each process of a job: which machines run it, and whether it is outsourced.</Text>
      </Flex>
      {!data ? <Spinner size="sm" /> : (
        <Table size="sm" data-testid="process-master">
          <Thead>
            <Tr><Th>Process</Th><Th>Machines</Th><Th textAlign="center">Outsource</Th><Th>Job Workers</Th><Th>Normally Done At</Th><Th /></Tr>
          </Thead>
          <Tbody>
            {data.rows.map((row) => (
              <ProcessRow
                key={row.code}
                row={row}
                options={data.options}
                canEdit={canEdit}
                onSaved={(saved) => setData((d) => ({ ...d, rows: d.rows.map((r) => (r.code === row.code ? saved : r)) }))}
              />
            ))}
          </Tbody>
        </Table>
      )}
    </Box>
  );
}
