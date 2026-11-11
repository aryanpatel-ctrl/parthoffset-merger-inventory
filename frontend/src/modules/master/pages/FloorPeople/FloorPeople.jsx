import { useCallback, useEffect, useRef, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Checkbox, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Table, Tbody, Td, Text, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/floor-people";
const LIMIT = 1000;
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const sameList = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

/**
 * A plant's shop-floor people: no login, a code, a department and the work centres they may run. A person who also
 * signs in names that user. Only what was changed is sent: the service refuses an inactive department, user or work
 * centre, and a person holding one must still be changeable in other ways.
 */
export default function FloorPeople() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("floorPerson_create");
  const mayChange = hasPermission("floorPerson_update");
  const [rows, setRows] = useState([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [plantId, setPlantId] = useState("");
  const [workCentreId, setWorkCentreId] = useState("");
  const [all, setAll] = useState(false);
  const [choices, setChoices] = useState({ plants: [], workCentres: [], departments: [], users: [] });
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    latest.current += 1;
    const asked = latest.current;
    try {
      const query = new URLSearchParams({ limit: LIMIT });
      if (all) query.set("status", "all");
      if (search.trim()) query.set("q", search.trim());
      if (plantId) query.set("plantId", plantId);
      if (workCentreId) query.set("workCentreId", workCentreId);
      const res = await apiClient.get(`${PATH}?${query}`);
      if (asked !== latest.current) return;
      setRows(res.data.data);
      setTotal(res.data.pagination.total);
    } catch (err) {
      showError("Error", err.message || "Could not load the people");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, search, plantId, workCentreId]);

  useEffect(() => {
    const wait = setTimeout(load, 250);
    return () => clearTimeout(wait);
  }, [load]);
  useEffect(() => {
    (async () => {
      try {
        const [options, departments, users] = await Promise.all([apiClient.get(`${PATH}/options`), apiClient.get("/department/dropdown"), apiClient.get("/user/dropdown")]);
        setChoices({ ...options.data, departments: departments.data, users: users.data });
      } catch (err) {
        showError("Error", err.message || "Could not load the lists to choose from");
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res.data));
      setForm(null);
      await load();
    } catch (err) {
      showError("Not saved", err.message || "Could not save the person");
    } finally {
      setSaving(false);
    }
  };
  const openAdd = () => setForm({ code: "", name: "", plantId: choices.plants[0]?._id || "", departmentId: "", userId: "", workCentreIds: [] });
  const openChange = async (r) => {
    try {
      const { data: p } = await apiClient.get(`${PATH}/${r._id}`);
      const values = { name: p.name, departmentId: p.departmentId || "", userId: p.userId || "", workCentreIds: p.workCentreIds };
      setForm({ id: p._id, code: p.code, plantId: p.plantId, plantName: p.plantName, departmentName: p.departmentName, userName: p.userName, held: p.workCentres, ...values, was: values });
    } catch (err) {
      showError("Error", err.message || "Could not open the person");
    }
  };
  const save = () => {
    const { id, was, code, name, plantId: plant, departmentId, userId, workCentreIds } = form;
    if (!id) {
      return send(() => apiClient.post(PATH, { code, name, plantId: plant, departmentId: departmentId || null, userId: userId || null, workCentreIds }), (p) => `${p.name} (${p.code}) saved`);
    }
    const changes = {};
    if (name.trim() !== was.name) changes.name = name;
    if (departmentId !== was.departmentId) changes.departmentId = departmentId || null;
    if (userId !== was.userId) changes.userId = userId || null;
    if (!sameList(workCentreIds, was.workCentreIds)) changes.workCentreIds = workCentreIds;
    // Nothing changed: nothing to save, and no word of a save
    if (!Object.keys(changes).length) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, changes), (p) => `${p.name} (${p.code}) saved`);
  };
  const setStatus = (r, status) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status }), (p) => `${p.name} ${p.status ? "is active" : "is inactive"}`);

  const filterCentres = choices.workCentres.filter((w) => !plantId || w.plantId === plantId);
  // The form's: the active ones of the person's plant, and any they hold that is inactive now, so it can be taken off
  const formCentres = !form ? [] : [
    ...choices.workCentres.filter((w) => w.plantId === form.plantId),
    ...(form.held || []).filter((h) => !choices.workCentres.some((w) => w._id === h._id)),
  ];
  const departments = form?.departmentId && !choices.departments.some((d) => d._id === form.departmentId) ? [...choices.departments, { _id: form.departmentId, name: form.departmentName }] : choices.departments;
  const users = form?.userId && !choices.users.some((u) => u._id === form.userId) ? [...choices.users, { _id: form.userId, name: form.userName }] : choices.users;
  const toggleCentre = (id, on) => setForm((f) => ({ ...f, workCentreIds: on ? [...f.workCentreIds, id] : f.workCentreIds.filter((x) => x !== id) }));

  return (
    <>
      <Helmet><title>Floor People | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">People on the shop floor, named as the operator and crew on production entries. They need no login. A person&apos;s code and plant stay once they are added.</Text>
            <HStack w="100%" justify="space-between">
              <HStack spacing={4}>
                <Input size="sm" w="14rem" aria-label="Search" placeholder="Search by name or code" value={search} onChange={(e) => setSearch(e.target.value)} />
                <FormControl w="11rem">
                  <CustomSelect placeholder="All plants" value={plantId} onChange={(e) => { setPlantId(e.target.value); setWorkCentreId(""); }}>
                    {choices.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl w="11rem">
                  <CustomSelect placeholder="All work centres" value={workCentreId} onChange={(e) => setWorkCentreId(e.target.value)}>
                    {filterCentres.map((w) => <option key={w._id} value={w._id}>{w.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <Checkbox size="sm" isChecked={all} onChange={(e) => setAll(e.target.checked)}>Show inactive</Checkbox>
              </HStack>
              {mayAdd && <CustomButton style={main} isDisabled={!choices.plants.length} onClick={openAdd}>Add person</CustomButton>}
            </HStack>
            <Table size="sm">
              <Thead><Tr>{["Code", "Name", "Plant", "Department", "Work centres", "State", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
              <Tbody>
                {rows.map((r) => (
                  <Tr key={r._id}>
                    <Td>{r.code}</Td><Td>{r.name}</Td><Td>{r.plantName}</Td><Td>{r.departmentName}</Td><Td>{r.workCentres.join(", ")}</Td>
                    <Td><Badge colorScheme={r.status === 1 ? "green" : "gray"}>{r.status === 1 ? "Active" : "Inactive"}</Badge></Td>
                    <Td>
                      {mayChange && (
                        <HStack justify="flex-end">
                          <CustomButton variant="outline" style={small} onClick={() => openChange(r)}>Change</CustomButton>
                          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, r.status === 1 ? 0 : 1)}>{r.status === 1 ? "Deactivate" : "Activate"}</CustomButton>
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
            {!rows.length && <Text fontSize="sm" color="gray.500">No people here.</Text>}
            {total > rows.length && <Text fontSize="sm" color="gray.500">Showing {rows.length} of {total}: search or filter to narrow them.</Text>}
          </VStack>
        </SectionLayout>
      </FormLayout>

      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.code}` : "Add person"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                {!form.id && (
                  <>
                    <FormControl>
                      <CustomFormLabel>Code</CustomFormLabel>
                      <Input size="sm" aria-label="Code" placeholder="Left blank: the next number" value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} />
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Plant</CustomFormLabel>
                      <CustomSelect value={form.plantId} onChange={(e) => setForm((f) => ({ ...f, plantId: e.target.value, workCentreIds: [] }))}>
                        {choices.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                  </>
                )}
                {form.id && <Text fontSize="sm">Plant: {form.plantName}</Text>}
                <FormControl><CustomFormLabel>Name</CustomFormLabel><Input size="sm" aria-label="Name" value={form.name} onChange={(e) => set("name", e.target.value)} /></FormControl>
                <FormControl>
                  <CustomFormLabel>Department</CustomFormLabel>
                  <CustomSelect placeholder="No department" value={form.departmentId} onChange={(e) => set("departmentId", e.target.value)}>
                    {departments.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Also signs in as</CustomFormLabel>
                  <CustomSelect isSearchable placeholder="No login" value={form.userId} onChange={(e) => set("userId", e.target.value)}>
                    {users.map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Work centres they may run</CustomFormLabel>
                  <VStack alignItems="flex-start" spacing={1}>
                    {formCentres.map((w) => <Checkbox key={w._id} size="sm" isChecked={form.workCentreIds.includes(w._id)} onChange={(e) => toggleCentre(w._id, e.target.checked)}>{w.name}</Checkbox>)}
                    {!formCentres.length && <Text fontSize="sm" color="gray.500">No work centres at this plant.</Text>}
                  </VStack>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
