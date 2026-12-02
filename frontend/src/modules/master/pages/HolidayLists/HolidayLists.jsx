import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Checkbox, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Stack,
  Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { formatDate } from "../../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import MasterHistory from "../../components/MasterHistory";

const PATH = "/inventory/holiday-lists";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
/** ERPNext's Weekly Off choices */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WORDS = { holidayListName: "Holiday List Name", fromDate: "From Date", toDate: "To Date", weeklyOff: "Weekly Off", isHalfDay: "Is Half Day", totalHolidays: "Total Holidays", holidays: "Holidays", status: "Status" };
const nextDay = (d) => new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)) + 1)).toISOString().slice(0, 10);
const weekdayOf = (d) => WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()];
const usedWords = (r) => [r.companies ? `${r.companies} compan${r.companies === 1 ? "y" : "ies"}` : "", r.plants ? `${r.plants} plant${r.plants === 1 ? "" : "s"}` : "", r.machines ? `${r.machines} machine${r.machines === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ") || "-";

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/** One Holiday List, read only (the list's View): its fields, its holidays, who names it (ERPNext's connections) and its history */
function HolidayListView({ id }) {
  const [row, setRow] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRow(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the Holiday List"); });
    return () => { live = false; };
  }, [id]);
  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!row) return <Spinner size="sm" />;
  const used = row.usedBy || {};
  const names = (list) => (list || []).map((x) => x.name).join(", ");
  return (
    <Stack spacing={5} data-testid="holiday-list-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Holiday List Name">{row.holidayListName}</Field>
        <Field label="Status">{row.status === 1 ? "Active" : "Inactive"}</Field>
        <Field label="From Date">{formatDate(row.fromDate)}</Field>
        <Field label="To Date">{formatDate(row.toDate)}</Field>
        <Field label="Weekly Off">{row.weeklyOff ? `${row.weeklyOff}${row.isHalfDay ? " (half day)" : ""}` : ""}</Field>
        <Field label="Total Holidays">{row.totalHolidays}</Field>
      </SimpleGrid>
      <Box>
        <Text fontSize="sm" fontWeight="600" mb={2}>Holidays</Text>
        {(row.holidays || []).length ? (
          <Table size="sm" variant="simple">
            <Thead><Tr><Th isNumeric>No.</Th><Th>Date</Th><Th>Day</Th><Th>Description</Th><Th>Weekly Off</Th><Th>Is Half Day</Th></Tr></Thead>
            <Tbody>
              {row.holidays.map((h) => (
                <Tr key={h._id || h.id}><Td isNumeric>{h.lineNo}</Td><Td>{formatDate(h.holidayDate)}</Td><Td>{weekdayOf(h.holidayDate)}</Td><Td>{h.description}</Td><Td>{h.weeklyOff ? "Yes" : ""}</Td><Td>{h.isHalfDay ? "Yes" : ""}</Td></Tr>
              ))}
            </Tbody>
          </Table>
        ) : <Text fontSize="sm" color="gray.500">No holidays yet.</Text>}
      </Box>
      <Box>
        <Text fontSize="sm" fontWeight="600" mb={2}>Connections</Text>
        <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
          <Field label="Company (default)">{names(used.companies)}</Field>
          <Field label="Plant (default)">{names(used.plants)}</Field>
          <Field label="Workstation">{names(used.machines)}</Field>
        </SimpleGrid>
      </Box>
      <MasterHistory history={row.history} words={WORDS} />
    </Stack>
  );
}

/**
 * Master › Holiday List (report 2026-12-01 item 22; ERPNext: Holiday List): a name, From Date and To Date, its holidays
 * (Date, Description, Weekly Off, Is Half Day: counts 0.5) and ERPNext's Add to Holidays (every date of the Weekly Off day between the dates). A
 * company and a plant name a default list (Master › Organisation), a machine its own (its form): capacity planning books
 * nothing on its days unless Allow Production on Holidays. Made inactive, never deleted. Rights: holidayList_read,
 * holidayList_create, holidayList_update
 */
export default function HolidayLists() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("holidayList_create");
  const mayChange = hasPermission("holidayList_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setRow = (i, key, value) => setForm((f) => ({ ...f, holidays: f.holidays.map((h, n) => (n === i ? { ...h, [key]: value } : h)) }));

  const send = async (action, title, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess(title, res?.message || words);
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the Holiday List");
    } finally {
      setSaving(false);
    }
  };
  const open = async (r) => {
    try {
      const res = await apiClient.get(`${PATH}/${r._id}`);
      const l = res.data;
      setForm({ id: l._id, holidayListName: l.holidayListName, fromDate: l.fromDate, toDate: l.toDate, weeklyOff: l.weeklyOff || "", isHalfDay: !!l.isHalfDay, holidays: (l.holidays || []).map((h) => ({ holidayDate: h.holidayDate, description: h.description, weeklyOff: !!h.weeklyOff, isHalfDay: !!h.isHalfDay })) });
    } catch (err) {
      showError("Not opened", err.response?.data?.message || err.message || "Could not open the Holiday List");
    }
  };
  const save = () => {
    const body = {
      holidayListName: form.holidayListName, fromDate: form.fromDate, toDate: form.toDate, weeklyOff: form.weeklyOff || null, isHalfDay: !!form.isHalfDay,
      holidays: form.holidays.filter((h) => h.holidayDate || h.description).map((h) => ({ holidayDate: h.holidayDate, description: h.description, weeklyOff: !!h.weeklyOff, isHalfDay: !!h.isHalfDay })),
    };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), "Saved", `Holiday List ${form.holidayListName} saved`);
  };
  // ERPNext's Add to Holidays: every date of the Weekly Off day between From Date and To Date not in the table yet
  const addWeekly = () => {
    if (!form.weeklyOff || !form.fromDate || !form.toDate || form.toDate < form.fromDate) return;
    const have = new Set(form.holidays.map((h) => h.holidayDate));
    const added = [];
    for (let d = form.fromDate; d <= form.toDate; d = nextDay(d)) if (weekdayOf(d) === form.weeklyOff && !have.has(d)) added.push({ holidayDate: d, description: form.weeklyOff, weeklyOff: true, isHalfDay: !!form.isHalfDay });
    setForm((f) => ({ ...f, holidays: [...f.holidays, ...added].sort((a, b) => String(a.holidayDate).localeCompare(String(b.holidayDate))) }));
    showSuccess("Weekly holidays added", added.length ? `${added.length} ${form.weeklyOff}${added.length === 1 ? "" : "s"} added: save to keep them.` : `Every ${form.weeklyOff} between the dates is already a holiday.`);
  };
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), "Saved", `Holiday List ${r.holidayListName} ${status ? "is active" : "is inactive"}`);
  // ERPNext's Total Holidays: a half day counts 0.5
  const total = form ? form.holidays.filter((h) => h.holidayDate).reduce((n, h) => n + (h.isHalfDay ? 0.5 : 1), 0) : 0;
  const datesOk = form && form.fromDate && form.toDate && form.toDate >= form.fromDate;

  return (
    <>
      <Helmet><title>Holiday List | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["holidayListName"]}
        preFilters={{ listStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Holiday List Name", value: "holidayListName", render: (r) => <Text as="span" fontWeight="semibold">{r.holidayListName}</Text> },
          { name: "From Date", value: "fromDate", render: (r) => formatDate(r.fromDate) },
          { name: "To Date", value: "toDate", render: (r) => formatDate(r.toDate) },
          { name: "Total Holidays", value: "totalHolidays", render: (r) => r.totalHolidays ?? 0 },
          { name: "Used By", value: "machines", render: (r) => usedWords(r) },
          { name: "Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="holiday-list-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm({ holidayListName: "", fromDate: "", toDate: "", weeklyOff: "", isHalfDay: false, holidays: [] })}
        updatePermission={mayChange}
        onEditClick={open}
        deletePermission={false}
        viewPermission
        ViewComponent={HolidayListView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (
          r.status === 1 ? (
            <CustomAlertDialog
              button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
              title={`Deactivate ${r.holidayListName}`}
              description={`${r.holidayListName} will no longer be offered to companies, plants and machines. Those that have it (${usedWords(r)}) keep it.`}
              confirmFunction={(reason) => setStatus(r, 0, reason)}
              confirmButton="Deactivate"
              cancelButton="Close"
              moduleName="holidayList"
              deactivating
              confirmColorScheme="blue"
            />
          ) : <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        ) : null}
        moduleName="holiday-lists"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="4xl" scrollBehavior="inside">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? form.holidayListName || "Holiday List" : "New Holiday List"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Holiday List Name</CustomFormLabel>
                  <Input size="sm" aria-label="Holiday List Name" value={form.holidayListName} maxLength={140} placeholder="Ahmedabad Holidays 2026" onChange={(e) => set("holidayListName", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>From Date</CustomFormLabel>
                  <Input size="sm" type="date" aria-label="From Date" value={form.fromDate} onChange={(e) => set("fromDate", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>To Date</CustomFormLabel>
                  <Input size="sm" type="date" aria-label="To Date" value={form.toDate} onChange={(e) => set("toDate", e.target.value)} />
                </FormControl>
              </SimpleGrid>
              <Text fontSize="sm" fontWeight="600" mt={5} mb={2}>Add Weekly Holidays</Text>
              <Flex gap={3} align="flex-end" wrap="wrap">
                <FormControl w="12rem">
                  <CustomFormLabel>Weekly Off</CustomFormLabel>
                  <Select size="sm" aria-label="Weekly Off" value={form.weeklyOff} onChange={(e) => set("weeklyOff", e.target.value)}>
                    <option value="">Choose a day</option>
                    {WEEKDAYS.map((d) => <option key={d} value={d}>{d}</option>)}
                  </Select>
                </FormControl>
                <Checkbox size="sm" mb={1} aria-label="Is Half Day" isChecked={!!form.isHalfDay} onChange={(e) => set("isHalfDay", e.target.checked)}><Text fontSize="xs">Is Half Day</Text></Checkbox>
                <CustomButton variant="outline" style={main} onClick={addWeekly} isDisabled={!form.weeklyOff || !datesOk}>Add to Holidays</CustomButton>
              </Flex>
              <Flex justify="space-between" align="center" mt={5} mb={2}>
                <Text fontSize="sm" fontWeight="600">Holidays</Text>
                <Text fontSize="xs" color="gray.600" data-testid="holiday-total">Total Holidays: {total}</Text>
              </Flex>
              <Table size="sm" variant="simple" data-testid="holiday-rows">
                <Thead><Tr><Th isNumeric>No.</Th><Th>Date</Th><Th>Description</Th><Th>Weekly Off</Th><Th>Is Half Day</Th><Th /></Tr></Thead>
                <Tbody>
                  {form.holidays.map((h, i) => (
                    <Tr key={i}>
                      <Td isNumeric>{i + 1}</Td>
                      <Td><Input size="sm" type="date" aria-label={`Row ${i + 1} date`} value={h.holidayDate} min={form.fromDate || undefined} max={form.toDate || undefined} onChange={(e) => setRow(i, "holidayDate", e.target.value)} /></Td>
                      <Td><Input size="sm" aria-label={`Row ${i + 1} description`} value={h.description} maxLength={200} onChange={(e) => setRow(i, "description", e.target.value)} /></Td>
                      <Td><Checkbox size="sm" aria-label={`Row ${i + 1} weekly off`} isChecked={!!h.weeklyOff} onChange={(e) => setRow(i, "weeklyOff", e.target.checked)} /></Td>
                      <Td><Checkbox size="sm" aria-label={`Row ${i + 1} half day`} isChecked={!!h.isHalfDay} onChange={(e) => setRow(i, "isHalfDay", e.target.checked)} /></Td>
                      <Td><CustomButton variant="outline" style={small} onClick={() => setForm((f) => ({ ...f, holidays: f.holidays.filter((_, n) => n !== i) }))}>Remove</CustomButton></Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
              <CustomButton variant="outline" style={{ ...small, marginTop: "0.5rem" }} onClick={() => setForm((f) => ({ ...f, holidays: [...f.holidays, { holidayDate: "", description: "", weeklyOff: false, isHalfDay: false }] }))}>Add Row</CustomButton>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={!form.holidayListName.trim() || !datesOk}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
