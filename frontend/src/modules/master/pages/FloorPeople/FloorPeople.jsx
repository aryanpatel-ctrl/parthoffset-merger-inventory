import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Checkbox, FormControl, HStack, FormErrorMessage, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select,
  SimpleGrid, Text, VStack,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import FloorPersonView from "./FloorPersonView";
import { EMOJI } from "../../../../utils/partyValidation";
import { CopyLinkDialog } from "../../../manufacturing/components/OperatorPhone";
import { copied } from "../../../manufacturing/copyLink";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";

const PATH = "/inventory/floor-people";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
// The server's rules for a person, caught before sending
const CODE = /^[A-Z0-9][A-Z0-9/_-]{0,29}$/;
/** A mobile number: 10 digits starting 6 to 9 (spaces, dashes and a leading +91 or 0 aside); none is fine */
const mobileIssue = (value) => {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const digits = text.replace(/[\s-]/g, "").replace(/^(\+?91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(digits) ? "" : "A mobile number is 10 digits, starting 6 to 9.";
};
const checkPerson = (form) => {
  const found = {};
  const name = String(form.name ?? "").trim();
  if (!name) found.name = "Name is required.";
  else if (name.length > 100) found.name = "Maximum 100 characters allowed.";
  else if (EMOJI.test(name)) found.name = "Emojis are not allowed.";
  const code = String(form.code ?? "").trim();
  if (!form.id && code && !CODE.test(code.toUpperCase())) found.code = "Code: capital letters, digits, / _ or - (up to 30 characters).";
  if (mobileIssue(form.mobile)) found.mobile = mobileIssue(form.mobile);
  return found;
};
const sameList = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
/** Skills compared as process and date (owner 2026-12-21) */
const skillKey = (list) => list.map((k) => `${k.operation}:${k.validUntil || ""}`).sort().join();

/** The tabs (owner 2026-11-17: the Job Sheet Preparation list on the Setup masters; the Inactive tab in place of Show inactive) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");

/**
 * Employees (owner 2026-11-19: the factory's workers; was Floor People): a plant's shop-floor people, no login, a code, a department and the work centres they may run. A person who also
 * signs in names that user. Only what was changed is sent: the service refuses an inactive department, user or work
 * centre, and a person holding one must still be changeable in other ways. The Job Sheet Preparation list (owner
 * 2026-11-17): the work centre on the left (who may run that press), the search box (name or code), the tabs, and each
 * row's Actions: View (the person, read only, with their login and work centres) and Edit (the form); Deactivate /
 * Activate beside them
 */
export default function FloorPeople() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("floorPerson_create");
  const mayChange = hasPermission("floorPerson_update");
  // Their phone link (owner 2026-12-26): copied, or stopped for a lost phone
  const mayLink = hasPermission("workOrder_floor");
  const [link, setLink] = useState(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [workCentreId, setWorkCentreId] = useState("");
  const [choices, setChoices] = useState({ plants: [], workCentres: [], departments: [], users: [], roles: [], processes: [] });
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  // Messages under the boxes (nothing is said until Save is pressed; a box's goes when it is edited)
  const [errors, setErrors] = useState({});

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

  const set = (key, value) => { setForm((f) => ({ ...f, [key]: value })); setErrors((e) => (e[key] ? { ...e, [key]: "" } : e)); };
  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res.data));
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      // A refusal that belongs to one box is shown under it, not as a toast
      const message = String(err?.message || "Could not save the person");
      const own = [
        [/code .* is already used|person.s code/i, "code"],
        [/mobile/i, "mobile"],
        [/needs a name|name is at most/i, "name"],
        [/is already shop-floor person|User not found/i, "userId"],
        [/Department not found|department/i, "departmentId"],
      ].find(([re]) => re.test(message));
      if (own) setErrors((e) => ({ ...e, [own[1]]: message }));
      else showError("Not saved", message);
    } finally {
      setSaving(false);
    }
  };
  // The form needs a plant to choose: not before the plants are in
  const openAdd = () => {
    if (!choices.plants.length) return showError("Not yet", "The plants are not loaded yet (or none is active): try again in a moment");
    setErrors({});
    return setForm({ code: "", name: "", plantId: choices.plants[0]._id, departmentId: "", userId: "", workCentreIds: [], skills: [], mobile: "", role: "operator" });
  };
  const openChange = async (r) => {
    setErrors({});
    try {
      const { data: p } = await apiClient.get(`${PATH}/${r._id}`);
      const values = { name: p.name, departmentId: p.departmentId || "", userId: p.userId || "", workCentreIds: p.workCentreIds, skills: (p.skills ?? []).map((k) => ({ operation: k.operation, validUntil: k.validUntil || "" })), mobile: p.mobile || "", role: p.role || "operator" };
      setForm({ id: p._id, code: p.code, plantId: p.plantId, plantName: p.plantName, departmentName: p.departmentName, userName: p.userName, held: p.workCentres, ...values, was: values });
    } catch (err) {
      showError("Error", err.message || "Could not open the person");
    }
  };
  const save = () => {
    const found = checkPerson(form);
    setErrors(found);
    if (Object.keys(found).length) return undefined;
    const { id, was, code, name, plantId: plant, departmentId, userId, workCentreIds, mobile, role } = form;
    const skills = form.skills.filter((k) => k.operation).map((k) => ({ operation: k.operation, validUntil: k.validUntil || null }));
    if (!id) {
      return send(() => apiClient.post(PATH, { code, name, plantId: plant, departmentId: departmentId || null, userId: userId || null, workCentreIds, skills, mobile: mobile.trim() || null, role }), (p) => `${p.name} (${p.code}) saved`);
    }
    const changes = {};
    if (name.trim() !== was.name) changes.name = name;
    if (departmentId !== was.departmentId) changes.departmentId = departmentId || null;
    if (userId !== was.userId) changes.userId = userId || null;
    if (!sameList(workCentreIds, was.workCentreIds)) changes.workCentreIds = workCentreIds;
    if (skillKey(skills) !== skillKey(was.skills.map((k) => ({ ...k, validUntil: k.validUntil || null })))) changes.skills = skills;
    if (mobile.trim() !== was.mobile) changes.mobile = mobile.trim() || null;
    if (role !== was.role) changes.role = role;
    // Nothing changed: nothing to save, and no word of a save
    if (!Object.keys(changes).length) return setForm(null);
    return send(() => apiClient.put(`${PATH}/${id}`, changes), (p) => `${p.name} (${p.code}) saved`);
  };
  const copyLink = async (r) => {
    setSaving(true);
    try { setLink(await copied((await apiClient.post(`/shop-floor/operators/${r._id}/copy-link`, {})).data)); } catch (err) { showError("No link", err.message || "Could not make the link"); } finally { setSaving(false); }
  };
  const stopLink = async (r) => {
    setSaving(true);
    try { await apiClient.post(`/shop-floor/operators/${r._id}/stop-link`, {}); showSuccess("Link stopped", `${r.name}'s link opens nothing any more`); } catch (err) { showError("Not stopped", err.message || "Could not stop the link"); } finally { setSaving(false); }
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), (p) => `${p.name} ${p.status ? "is active" : "is inactive"}`);

  // A work centre's name, with its plant's when there are several plants (two may have a press of one name)
  const plantName = (id) => choices.plants.find((p) => p._id === id)?.name;
  const centreName = (w) => (choices.plants.length > 1 && plantName(w.plantId) ? `${w.name} (${plantName(w.plantId)})` : w.name);
  // The form's: the active ones of the person's plant, and any they hold that is inactive now, so it can be taken off
  const formCentres = !form ? [] : [
    ...choices.workCentres.filter((w) => w.plantId === form.plantId),
    ...(form.held || []).filter((h) => !choices.workCentres.some((w) => w._id === h._id)),
  ];
  const departments = form?.departmentId && !choices.departments.some((d) => d._id === form.departmentId) ? [...choices.departments, { _id: form.departmentId, name: form.departmentName }] : choices.departments;
  const users = form?.userId && !choices.users.some((u) => u._id === form.userId) ? [...choices.users, { _id: form.userId, name: form.userName }] : choices.users;
  const roleName = (v) => choices.roles.find((r) => r.value === v)?.label || v || "-";
  // Skills: one row a process, a date it runs out (none: no end); a process the person holds but now inactive stays listed
  const processName = (code) => choices.processes.find((o) => o.value === code)?.label || code;
  const processChoices = !form ? [] : [...choices.processes, ...form.skills.filter((k) => k.operation && !choices.processes.some((o) => o.value === k.operation)).map((k) => ({ value: k.operation, label: k.operation }))];
  const setSkill = (i, key, value) => setForm((f) => ({ ...f, skills: f.skills.map((k, j) => (j === i ? { ...k, [key]: value } : k)) }));
  // A machine ticked brings its processes in as skills (no end date), to change or remove; unticking leaves the skills
  const toggleCentre = (id, on) => setForm((f) => {
    const kinds = on ? (choices.workCentres.find((w) => w._id === id)?.operationKinds ?? []).filter((k) => choices.processes.some((o) => o.value === k) && !f.skills.some((x) => x.operation === k)) : [];
    return { ...f, workCentreIds: on ? [...f.workCentreIds, id] : f.workCentreIds.filter((x) => x !== id), skills: [...f.skills, ...kinds.map((operation) => ({ operation, validUntil: "" }))] };
  });

  return (
    <>
      <Helmet><title>Employees | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${PATH}${workCentreId ? `?workCentreId=${encodeURIComponent(workCentreId)}` : ""}`}
        jobSheetStyle
        searchFields={["code", "name"]}
        preFilters={{ personStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Code", value: "code", render: (r) => <Text as="span">{r.code}</Text> },
          { name: "Name", value: "name", render: (r) => r.name },
          { name: "Plant", value: "plantName", render: (r) => r.plantName || "-" },
          { name: "Department", value: "departmentName", render: (r) => r.departmentName || "-" },
          { name: "Role", value: "role", render: (r) => roleName(r.role) },
          { name: "Mobile", value: (r) => r.mobile, sortValue: null, render: (r) => r.mobile || "-" },
          // No value: not a column the server sorts by, so its header does not offer to
          { name: "Machines they run", render: (r) => <Text as="span" noOfLines={1} maxW="20rem">{(r.workCentres ?? []).join(", ") || "-"}</Text> },
          { name: "Skills", render: (r) => <Text as="span" noOfLines={1} maxW="16rem">{(r.skills ?? []).join(", ") || "-"}</Text> },
          { name: "Employee Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtonsLeft={
          <Select size="xs" fontSize="xs" w={{ base: "120px", lg: "170px" }} placeholder="All work centres" value={workCentreId} onChange={(e) => setWorkCentreId(e.target.value)}
            bg="white" borderRadius="md" borderColor="#4C585B" aria-label="Work centre" data-testid="floor-people-work-centre">
            {choices.workCentres.map((w) => <option key={w._id} value={w._id}>{centreName(w)}</option>)}
          </Select>
        }
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="floor-people-tabs" />}
        createPermission={mayAdd}
        onCreateClick={openAdd}
        updatePermission={mayChange}
        onEditClick={(r) => openChange(r)}
        deletePermission={false}
        viewPermission
        ViewComponent={FloorPersonView}
        extraActionsInMenu
        renderExtraActions={mayChange || mayLink ? (r) => (<>
          {mayLink && r.status === 1 && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => copyLink(r)}>Copy link</CustomButton>}
          {mayLink && r.status === 1 && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => stopLink(r)}>Stop link</CustomButton>}
          {!mayChange ? null : r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.name}`}
              description={`${r.name} will no longer be chosen on new work. Entries already made stay.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="floorPerson"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>}
        </>) : null}
        moduleName="floorPeople"
      />

      <CopyLinkDialog link={link} onClose={() => setLink(null)} />
      <Modal isOpen={!!form} onClose={() => setForm(null)}>
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change ${form.code}` : "Add employee"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <Text fontSize="sm" color="gray.600">The factory&apos;s workers: Production Planning offers a machine&apos;s operators from here, and production entries name them. They need no login. An employee&apos;s code and plant stay once they are added.</Text>
                {!form.id && (
                  <>
                    <FormControl isInvalid={!!errors.code}>
                      <CustomFormLabel>Code</CustomFormLabel>
                      <Input size="sm" aria-label="Code" placeholder="Left blank: the next number" maxLength={30} value={form.code} onChange={(e) => set("code", e.target.value.toUpperCase())} />
                      {errors.code && <FormErrorMessage>{errors.code}</FormErrorMessage>}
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
                <FormControl isRequired isInvalid={!!errors.name}>
                  <CustomFormLabel>Name</CustomFormLabel>
                  <Input size="sm" aria-label="Name" maxLength={100} value={form.name} onChange={(e) => set("name", e.target.value)} />
                  {errors.name && <FormErrorMessage>{errors.name}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.departmentId}>
                  <CustomFormLabel>Department</CustomFormLabel>
                  <CustomSelect placeholder="No department" value={form.departmentId} onChange={(e) => set("departmentId", e.target.value)}>
                    {departments.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
                  </CustomSelect>
                  {errors.departmentId && <FormErrorMessage>{errors.departmentId}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Role</CustomFormLabel>
                  <CustomSelect aria-label="Role" value={form.role} onChange={(e) => set("role", e.target.value)}>
                    {choices.roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                  </CustomSelect>
                </FormControl>
                <FormControl isInvalid={!!errors.mobile}>
                  <CustomFormLabel>Mobile</CustomFormLabel>
                  <Input size="sm" aria-label="Mobile" inputMode="numeric" placeholder="10 digits" value={form.mobile} onChange={(e) => set("mobile", e.target.value.replace(/[^0-9+\s-]/g, "").slice(0, 16))} />
                  {errors.mobile && <FormErrorMessage>{errors.mobile}</FormErrorMessage>}
                </FormControl>
                <FormControl isInvalid={!!errors.userId}>
                  <CustomFormLabel>Also signs in as</CustomFormLabel>
                  <CustomSelect isSearchable placeholder="No login" value={form.userId} onChange={(e) => set("userId", e.target.value)}>
                    {users.map((u) => <option key={u._id} value={u._id}>{u.name}</option>)}
                  </CustomSelect>
                  {errors.userId && <FormErrorMessage>{errors.userId}</FormErrorMessage>}
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Machines they run</CustomFormLabel>
                  <VStack alignItems="flex-start" spacing={1}>
                    {formCentres.map((w) => <Checkbox key={w._id} size="sm" isChecked={form.workCentreIds.includes(w._id)} onChange={(e) => toggleCentre(w._id, e.target.checked)}>{w.name}</Checkbox>)}
                    {!formCentres.length && <Text fontSize="sm" color="gray.500">No work centres at this plant.</Text>}
                  </VStack>
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Skills (processes they may run, until a date)</CustomFormLabel>
                  <VStack alignItems="stretch" spacing={1} data-testid="floor-person-skills">
                    {form.skills.map((k, i) => (
                      <HStack key={i} spacing={2}>
                        <Select size="sm" aria-label={`Skill ${i + 1}`} placeholder="Choose a process" value={k.operation} onChange={(e) => setSkill(i, "operation", e.target.value)}>
                          {processChoices.filter((o) => o.value === k.operation || !form.skills.some((x) => x.operation === o.value)).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                        <Input size="sm" type="date" w="11rem" aria-label={`${processName(k.operation)} valid until`} title="Valid until (empty: no end)" value={k.validUntil} onChange={(e) => setSkill(i, "validUntil", e.target.value)} />
                        <CustomButton variant="outline" style={small} onClick={() => setForm((f) => ({ ...f, skills: f.skills.filter((_, j) => j !== i) }))}>Remove</CustomButton>
                      </HStack>
                    ))}
                    <CustomButton variant="outline" style={small} alignSelf="flex-start" isDisabled={form.skills.length >= processChoices.length}
                      onClick={() => setForm((f) => ({ ...f, skills: [...f.skills, { operation: "", validUntil: "" }] }))}>Add skill</CustomButton>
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
