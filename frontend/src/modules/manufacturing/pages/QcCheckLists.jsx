import { createContext, useContext, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Button, Checkbox, Flex, FormControl, FormLabel, Grid, HStack, IconButton, Input, Menu, MenuButton, MenuItemOption, MenuList, MenuOptionGroup, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Skeleton, Text,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const serverUrl = import.meta.env.VITE_SERVER_URL;

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const blankRow = () => ({ parameter: "", numeric: false, min: "", max: "", unit: "", expected: "", whenOperations: [] });

/** A check list's tabs (owner 2026-11-17: as the Job Sheet list, one per status, no dropdown) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["in_use", "taken_off"] },
  in_use: { label: "In use", color: "#1BC5BD", statuses: ["in_use"] },
  taken_off: { label: "Taken off", color: "#4A5568", statuses: ["taken_off"] },
};
const listStatus = (l) => l.listStatus ?? (l.active ? "in_use" : "taken_off");
const forWords = (l) => (l.stage === "final" ? "Final check" : `In process: ${l.operationLabel}`);

/** What a list's form fields start from: the list's own, or a new one's */
const valuesOf = (list) => (list ? {
  name: list.name, stage: list.stage, operation: list.operation ?? "", categoryIds: list.categoryIds ?? [],
  parameters: list.parameters.map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min ?? "", max: p.max ?? "", unit: p.unit ?? "", expected: p.expected ?? "", whenOperations: p.whenOperations ?? [] })),
} : { name: "", stage: "final", operation: "", categoryIds: [], parameters: [blankRow()] });

/** The page's own parts the list's View pop-up reads: the form's choices, and its Edit */
const QcListsContext = createContext(null);

/** One check list's fields (ERPNext: the Quality Inspection Template form): who it is for, and its parameters. viewOnly: every field shown, none changed */
function CheckListFields({ v, setV, form, viewOnly = false }) {
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }));
  const setRow = (i, k, val) => setV((x) => ({ ...x, parameters: x.parameters.map((p, n) => (n === i ? { ...p, [k]: val } : p)) }));
  const pick = (id) => set("categoryIds", v.categoryIds.includes(id) ? v.categoryIds.filter((c) => c !== id) : [...v.categoryIds, id]);
  return (
    <Box as="fieldset" disabled={viewOnly} border="none" p={0} m={0} minW={0}>
      <Grid templateColumns={{ base: "1fr", md: "2fr 1fr 1fr" }} gap={4} mb={5}>
        <FormControl isRequired><FormLabel {...label}>Name</FormLabel><Input {...field} value={v.name} onChange={(e) => set("name", e.target.value)} aria-label="Check list name" placeholder="e.g. Pharma carton final check" /></FormControl>
        <FormControl><FormLabel {...label}>For</FormLabel>
          <Select {...field} value={v.stage} onChange={(e) => set("stage", e.target.value)} aria-label="For"><option value="final">The final check (finished goods)</option><option value="in_process">An in-process check (a step)</option></Select></FormControl>
        {v.stage === "in_process" && (
          <FormControl isRequired><FormLabel {...label}>Step</FormLabel>
            <Select {...field} value={v.operation} onChange={(e) => set("operation", e.target.value)} placeholder="Choose" aria-label="Step">{form.operations.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</Select></FormControl>
        )}
      </Grid>
      <Box mb={5}>
        <Text {...label}>{`Categories (none chosen: every category without a list of its own${v.stage === "in_process" ? " for this step" : ""})`}</Text>
        {form.categories.length === 0 ? <Text fontSize="sm" color="fg.subtle">No categories yet: add them under Master › Category.</Text> : (
          <Flex wrap="wrap" gap={3} maxH="8rem" overflowY="auto" p={2} border="1px solid" borderColor="border.default" borderRadius="md" data-testid="check-list-categories">
            {form.categories.map((c) => <Checkbox key={c._id} size="sm" isChecked={v.categoryIds.includes(c._id)} onChange={() => pick(c._id)}>{c.name}</Checkbox>)}
          </Flex>
        )}
      </Box>
      <Text fontSize="sm" fontWeight="semibold" mb={2}>What is checked</Text>
      <Text fontSize="xs" color="fg.subtle" mb={3}>A number passes when every reading is within its min and max; a text when it reads as expected. A text with nothing expected is judged by hand: pass, fail or not applicable.</Text>
      {v.parameters.map((p, i) => (
        <Grid key={i} templateColumns={{ base: "1fr", md: "2fr 7rem 1fr 1fr 6rem 11rem 2rem" }} gap={2} mb={2} alignItems="end" data-testid={`param-${i + 1}`}>
          <FormControl><FormLabel {...label}>{`${i + 1}. Parameter`}</FormLabel><Input {...field} value={p.parameter} onChange={(e) => setRow(i, "parameter", e.target.value)} aria-label={`Parameter ${i + 1}`} placeholder="e.g. Board GSM" /></FormControl>
          <FormControl><FormLabel {...label}>Kind</FormLabel>
            <Select {...field} value={p.numeric ? "number" : "text"} onChange={(e) => setRow(i, "numeric", e.target.value === "number")} aria-label={`Kind ${i + 1}`}><option value="number">Number</option><option value="text">Text</option></Select></FormControl>
          {p.numeric ? (
            <>
              <FormControl><FormLabel {...label}>Min</FormLabel><Input type="number" {...field} value={p.min} onChange={(e) => setRow(i, "min", e.target.value)} aria-label={`Min ${i + 1}`} /></FormControl>
              <FormControl><FormLabel {...label}>Max</FormLabel><Input type="number" {...field} value={p.max} onChange={(e) => setRow(i, "max", e.target.value)} aria-label={`Max ${i + 1}`} /></FormControl>
              <FormControl><FormLabel {...label}>Unit</FormLabel><Input {...field} value={p.unit} onChange={(e) => setRow(i, "unit", e.target.value)} aria-label={`Unit ${i + 1}`} placeholder="mm" /></FormControl>
            </>
          ) : (
            <FormControl gridColumn={{ md: "span 3" }}><FormLabel {...label}>Expected (blank: judged by hand)</FormLabel><Input {...field} value={p.expected} onChange={(e) => setRow(i, "expected", e.target.value)} aria-label={`Expected ${i + 1}`} placeholder="e.g. Grade A" /></FormControl>
          )}
          {/* Asked only of a job with one of these steps (Glue bond: pasting); none chosen: every job */}
          <FormControl><FormLabel {...label}>Only when the job has</FormLabel>
            <Menu closeOnSelect={false}>
              <MenuButton as={Button} size="sm" variant="outline" w="100%" fontWeight="normal" textAlign="left" aria-label={`Only when the job has ${i + 1}`} isDisabled={viewOnly}>
                <Text noOfLines={1} fontSize="xs">{(p.whenOperations || []).length ? p.whenOperations.map((k) => form.operations.find((o) => o.key === k)?.label || k).join(", ") : "Every job"}</Text>
              </MenuButton>
              <MenuList maxH="16rem" overflowY="auto" zIndex="popover">
                <MenuOptionGroup type="checkbox" value={p.whenOperations || []} onChange={(val) => setRow(i, "whenOperations", Array.isArray(val) ? val : [val])}>
                  {form.operations.map((o) => <MenuItemOption key={o.key} value={o.key} fontSize="sm">{o.label}</MenuItemOption>)}
                </MenuOptionGroup>
              </MenuList>
            </Menu>
          </FormControl>
          {viewOnly ? <Box /> : <IconButton aria-label={`Remove parameter ${i + 1}`} icon={<span aria-hidden>×</span>} size="sm" variant="ghost" onClick={() => set("parameters", v.parameters.filter((_, n) => n !== i))} />}
        </Grid>
      ))}
      {!viewOnly && <Button size="xs" variant="ghost" onClick={() => set("parameters", [...v.parameters, blankRow()])}>+ Add parameter</Button>}
    </Box>
  );
}

/** One check list made or changed (the list's Create, and its row's Edit): saved, or taken off or used again */
function CheckListDialog({ list, form, onClose, onSave, onActive, busy }) {
  const [v, setV] = useState(() => valuesOf(list));
  const save = () => onSave({
    ...v, operation: v.stage === "in_process" ? v.operation : null,
    parameters: v.parameters.filter((p) => p.parameter.trim()).map((p) => ({ ...p, min: p.numeric && p.min !== "" ? Number(p.min) : null, max: p.numeric && p.max !== "" ? Number(p.max) : null })),
  });
  return (
    <Modal isOpen onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="check-list-dialog">
        <ModalHeader fontSize="lg">{list ? list.name : "New QC check list"}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <CheckListFields v={v} setV={setV} form={form} />
        </ModalBody>
        <ModalFooter gap={2}>
          {list && <Button size="sm" variant="ghost" mr="auto" onClick={() => onActive(list, !list.active)} isLoading={busy}>{list.active ? "Take it off" : "Use it again"}</Button>}
          <Button size="sm" variant="secondary" onClick={onClose}>Close</Button>
          <Button size="sm" variant="primary" onClick={save} isLoading={busy} isDisabled={!v.name.trim() || (v.stage === "in_process" && !v.operation)}>Save</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** The list's View (its pop-up): the check list read only; its Edit (with the right) opens it to change */
function CheckListView({ id, onClose }) {
  const page = useContext(QcListsContext);
  const [list, setList] = useState(null);
  useEffect(() => {
    let live = true;
    apiClient.get(`/qc-check-lists/${id}`).then((res) => live && setList(res.data)).catch(() => live && setList(false));
    return () => { live = false; };
  }, [id]);
  if (list === false) return <Text fontSize="sm" color="fg.subtle">This check list could not be read.</Text>;
  if (!list || !page?.form) return <Skeleton h="120px" />;
  return (
    <Box data-testid="check-list-view">
      <HStack spacing={3} mb={4}>
        <Text fontSize="lg" fontWeight="semibold">{list.name}</Text>
        <StatusBadge tabs={TABS} status={listStatus(list)} />
      </HStack>
      <CheckListFields v={valuesOf(list)} setV={() => {}} form={page.form} viewOnly />
      <HStack justify="flex-end" spacing={2} mt={4}>
        <Button size="sm" variant="secondary" onClick={() => onClose?.()}>Close</Button>
        {page.mayChange && <Button size="sm" variant="secondary" onClick={() => { onClose?.(); page.edit(list); }}>Edit</Button>}
      </HStack>
    </Box>
  );
}

/**
 * QC Check Lists (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template): what the final
 * check asks of each category's finished goods, and what a step's in-process check asks. The Job Sheet Preparation list
 * (owner 2026-11-17): the search box, one tab per status, the table, and each row's Actions: View (the list, read only)
 * and Edit (its form: changed, taken off or used again). Create makes a new one
 */
export default function QcCheckLists() {
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [form, setForm] = useState(null);
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [reload, setReload] = useState(0);
  // { list (null: a new one) }: the form open to make or change one
  const [open, setOpen] = useState(null);
  useEffect(() => {
    apiClient.get("/qc-check-lists/form").then((res) => setForm(res.data)).catch(() => setForm({ categories: [], operations: [] }));
  }, []);
  const done = () => { setOpen(null); setReload((n) => n + 1); };
  const save = async (body) => {
    const target = open?.list;
    if (await act(() => (target ? apiClient.post(`/qc-check-lists/${target._id ?? target.id}`, body) : apiClient.post("/qc-check-lists", body)), `${body.name} saved`, "Not saved")) done();
  };
  const setActive = async (l, active) => {
    if (await act(() => apiClient.post(`/qc-check-lists/${l._id ?? l.id}/active`, { active }), active ? `${l.name} is in use again` : `${l.name} is taken off`, "Not changed")) done();
  };
  const edit = (l) => setOpen({ list: l });
  const opLabel = (k) => form?.operations?.find((o) => o.key === k)?.label || k;

  return (
    <QcListsContext.Provider value={{ form, mayChange, edit }}>
      <Box data-testid="qc-check-lists">
        <Helmet><title>QC Check Lists | Parthoffset</title></Helmet>
        <Box data-testid="qc-lists">
          <ListingLayout
            url={`${serverUrl}/qc-check-lists`}
            searchFields={["name"]}
            preFilters={{ listStatus: { $in: TABS[tab].statuses } }}
            query={query}
            setQuery={setQuery}
            filters={filters}
            setFilters={setFilters}
            status="all"
            reload={reload}
            columns={[
              { name: "Check List", value: "name", render: (l) => <Text as="span" fontWeight="semibold" data-testid={`qc-list-${l.name}`}>{l.name}</Text> },
              { name: "For", value: "stage", render: (l) => <Box><Text fontSize="sm">{forWords(l)}</Text><Text fontSize="xs" color="fg.subtle">{l.categoryNames?.length ? l.categoryNames.join(", ") : "every other category"}</Text></Box> },
              // No value: not sorted on (the server sorts on the name, the step, the status and the change)
              { name: "Asks", render: (l) => <Text as="span" fontSize="xs" color="fg.muted" noOfLines={2} maxW="28rem" whiteSpace="normal">{(l.parameters ?? []).map((p) => `${p.parameter} (${p.spec}${p.whenOperations?.length ? `; only with ${p.whenOperations.map(opLabel).join("/")}` : ""})`).join(" · ")}</Text> },
              { name: "List Status", value: "listStatus", render: (l) => <StatusBadge tabs={TABS} status={listStatus(l)} /> },
              { name: "Changed", value: "updatedAt", render: (l) => (l.updatedAt ? formatDate(l.updatedAt) : "-") },
            ]}
            extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="qc-lists-tabs" />}
            createPermission={mayChange}
            onCreateClick={() => setOpen({ list: null })}
            updatePermission={mayChange}
            deletePermission={false}
            viewPermission
            ViewComponent={CheckListView}
            onEditClick={(row) => edit(row)}
            moduleName="qcCheckLists"
          />
        </Box>
        <Text px={2} fontSize="xs" color="fg.subtle">With no list for a category, the final check asks the default carton checks, judged by hand.</Text>
        {open && form && <CheckListDialog key={open.list?._id ?? open.list?.id ?? "new"} list={open.list} form={form} onClose={() => setOpen(null)} onSave={save} onActive={setActive} busy={busy} />}
      </Box>
    </QcListsContext.Provider>
  );
}
