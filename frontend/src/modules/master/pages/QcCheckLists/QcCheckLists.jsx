import { createContext, useContext, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Button, Checkbox, Flex, FormControl, FormLabel, Grid, HStack, IconButton, Input, Menu, MenuButton, MenuItemOption, MenuList, MenuOptionGroup, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Skeleton, Text,
} from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../../hooks/usePermission";
import { useDocAction } from "../../../../shared/doc/useFlowDoc";
import { formatDate } from "../../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const blankRow = () => ({ parameter: "", numeric: false, min: "", max: "", target: "", samples: "", instrument: "", instrumentId: "", unit: "", expected: "", whenOperations: [] });

/** A check list's tabs (owner 2026-11-17: as the Job Sheet list, one per status, no dropdown) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["in_use", "taken_off"] },
  in_use: { label: "In use", color: "#1BC5BD", statuses: ["in_use"] },
  taken_off: { label: "Taken off", color: "#6c757d", statuses: ["taken_off"] },
};
const listStatus = (l) => l.listStatus ?? (l.active ? "in_use" : "taken_off");
const forWords = (l) => (l.stage === "final" ? "Final check" : `In process: ${l.operationLabel}`);

/** What a list's form fields start from: the list's own, or a new one's */
const valuesOf = (list) => (list ? {
  name: list.name, stage: list.stage, operation: list.operation ?? "", categoryIds: list.categoryIds ?? [],
  // For named products or customers alone (0368): { _id, name }
  products: list.products ?? [], clients: list.clients ?? [],
  parameters: list.parameters.map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min ?? "", max: p.max ?? "", target: p.target ?? "", samples: p.samples ?? "", instrument: p.instrument ?? "", instrumentId: p.instrumentId ?? "", unit: p.unit ?? "", expected: p.expected ?? "", whenOperations: p.whenOperations ?? [] })),
} : { name: "", stage: "final", operation: "", categoryIds: [], products: [], clients: [], parameters: [blankRow()] });

/** The products or the customers a template is for: searched by a word, added as a chip, taken off by its × */
function ForPick({ kind, title, chosen, onChange, viewOnly }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState([]);
  useEffect(() => {
    if (q.trim().length < 2) { setFound([]); return undefined; }
    let live = true;
    const timer = setTimeout(() => {
      apiClient.get(`/qc-check-lists/pick?kind=${kind}&q=${encodeURIComponent(q.trim())}`).then((res) => live && setFound(res?.data || [])).catch(() => live && setFound([]));
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [q, kind]);
  const has = (id) => chosen.some((c) => c._id === id);
  return (
    <Box data-testid={`check-list-${kind}s`}>
      <Text {...label}>{title}</Text>
      <Flex wrap="wrap" gap={1} mb={chosen.length ? 1 : 0}>
        {chosen.map((c) => (
          <HStack key={c._id} spacing={1} px={2} py="1px" borderRadius="md" bg="blue.50" border="1px solid" borderColor="blue.200">
            <Text fontSize="xs">{c.name}</Text>
            {!viewOnly && <Box as="button" type="button" fontSize="xs" aria-label={`Take off ${c.name}`} onClick={() => onChange(chosen.filter((x) => x._id !== c._id))}>×</Box>}
          </HStack>
        ))}
      </Flex>
      {!viewOnly && (
        <Box position="relative">
          <Input {...field} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name to search" aria-label={`Search ${title}`} />
          {found.length > 0 && (
            <Box position="absolute" zIndex="popover" bg="white" border="1px solid" borderColor="border.default" borderRadius="md" w="100%" maxH="12rem" overflowY="auto" boxShadow="md">
              {found.map((f) => (
                <Box key={f._id} px={2} py={1} fontSize="xs" cursor={has(f._id) ? "default" : "pointer"} color={has(f._id) ? "fg.subtle" : undefined} _hover={{ bg: "gray.50" }}
                  onClick={() => { if (!has(f._id)) onChange([...chosen, { _id: f._id, name: f.name }]); setQ(""); setFound([]); }} data-testid={`pick-${kind}`}>
                  {f.name}{f.clientName ? ` · ${f.clientName}` : ""}{has(f._id) ? " (chosen)" : ""}
                </Box>
              ))}
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}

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
      {v.stage === "in_process" && (viewOnly ? v.products.length + v.clients.length > 0 : true) && (
        <Grid templateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={4} mb={5}>
          <ForPick kind="product" title="Only for these products (asked before every other template of the step)" chosen={v.products} onChange={(val) => set("products", val)} viewOnly={viewOnly} />
          <ForPick kind="client" title="Only for these customers (when the product has none of its own)" chosen={v.clients} onChange={(val) => set("clients", val)} viewOnly={viewOnly} />
        </Grid>
      )}
      {!(v.stage === "in_process" && v.products.length + v.clients.length > 0) && (
      <Box mb={5}>
        <Text {...label}>{`Categories (none chosen: every category without a list of its own${v.stage === "in_process" ? " for this step" : ""})`}</Text>
        {form.categories.length === 0 ? <Text fontSize="sm" color="fg.subtle">No categories yet: add them under Master › Category.</Text> : (
          <Flex wrap="wrap" gap={3} maxH="8rem" overflowY="auto" p={2} border="1px solid" borderColor="border.default" borderRadius="md" data-testid="check-list-categories">
            {form.categories.map((c) => <Checkbox key={c._id} size="sm" isChecked={v.categoryIds.includes(c._id)} onChange={() => pick(c._id)}>{c.name}</Checkbox>)}
          </Flex>
        )}
      </Box>
      )}
      <Text fontSize="sm" fontWeight="semibold" mb={2}>What is checked</Text>
      <Text fontSize="xs" color="fg.subtle" mb={3}>A number passes when every reading is within its min and max; a text when it reads as expected. A text with nothing expected is judged by hand: pass, fail or not applicable.</Text>
      {v.parameters.map((p, i) => (
        <Box key={i}>
        <Grid templateColumns={{ base: "1fr", md: "2fr 7rem 1fr 1fr 6rem 11rem 2rem" }} gap={2} mb={2} alignItems="end" data-testid={`param-${i + 1}`}>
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
        {p.numeric && (
          <Grid templateColumns={{ base: "1fr", md: "2fr 7rem 1fr 1fr 6rem 11rem 2rem" }} gap={2} mb={3} mt={-1} alignItems="end" data-testid={`param-more-${i + 1}`}>
            <FormControl><FormLabel {...label}>Read with (instrument)</FormLabel><Select {...field} value={p.instrumentId || (p.instrument ? "typed" : "")} onChange={(e) => { const x = (form.instruments || []).find((y) => y._id === e.target.value); setV((all) => ({ ...all, parameters: all.parameters.map((q, k) => (k === i ? { ...q, instrumentId: x?._id || "", instrument: x?.name || "" } : q)) })); }} aria-label={`Instrument ${i + 1}`}>
                <option value="">None</option>
                {/* One typed before the master was made stays as it was written */}
                {p.instrument && !(form.instruments || []).some((x) => x._id === p.instrumentId) && <option value={p.instrumentId || "typed"}>{p.instrument}</option>}
                {(form.instruments || []).filter((x) => x.status === 1 || x._id === p.instrumentId).map((x) => <option key={x._id} value={x._id}>{`${x.name} (${x.code})${x.overdue ? ", calibration due" : ""}`}</option>)}
              </Select></FormControl>
            <Box />
            <FormControl><FormLabel {...label}>Target</FormLabel><Input type="number" {...field} value={p.target} onChange={(e) => setRow(i, "target", e.target.value)} aria-label={`Target ${i + 1}`} /></FormControl>
            <FormControl><FormLabel {...label}>Samples read</FormLabel><Input type="number" min={1} max={10} {...field} value={p.samples} onChange={(e) => setRow(i, "samples", e.target.value)} aria-label={`Samples ${i + 1}`} placeholder="1" /></FormControl>
          </Grid>
        )}
        </Box>
      ))}
      {!viewOnly && <Button size="xs" variant="ghost" onClick={() => set("parameters", [...v.parameters, blankRow()])}>+ Add parameter</Button>}
    </Box>
  );
}

/** One check list made or changed (the list's Create, and its row's Edit): saved, or taken off or used again */
function CheckListDialog({ list, form, onClose, onSave, onActive, busy }) {
  const [v, setV] = useState(() => valuesOf(list));
  const save = () => onSave({
    ...v, operation: v.stage === "in_process" ? v.operation : null, products: undefined, clients: undefined,
    productIds: v.stage === "in_process" ? v.products.map((p) => p._id) : [], clientIds: v.stage === "in_process" ? v.clients.map((c) => c._id) : [],
    categoryIds: v.stage === "in_process" && v.products.length + v.clients.length > 0 ? [] : v.categoryIds,
    parameters: v.parameters.filter((p) => p.parameter.trim()).map((p) => ({ ...p, min: p.numeric && p.min !== "" ? Number(p.min) : null, max: p.numeric && p.max !== "" ? Number(p.max) : null, target: p.numeric && p.target !== "" ? Number(p.target) : null, samples: p.numeric && p.samples !== "" ? Number(p.samples) : null, instrument: p.numeric ? p.instrument || null : null })),
  });
  return (
    <Modal isOpen onClose={onClose} size="4xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="check-list-dialog">
        <ModalHeader fontSize="lg">{list ? list.name : "New QC template"}</ModalHeader>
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
  if (list === false) return <Text fontSize="sm" color="fg.subtle">This QC template could not be read.</Text>;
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
    Promise.all([apiClient.get("/qc-check-lists/form"), apiClient.get("/qc-instruments").catch(() => ({ data: [] }))])
      .then(([res, own]) => setForm({ ...res.data, instruments: own.data || [] })).catch(() => setForm({ categories: [], operations: [], instruments: [] }));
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
        <Helmet><title>QC Templates | Parthoffset</title></Helmet>
        <Box data-testid="qc-lists">
          <ListingLayout
            url="/qc-check-lists"
            searchFields={["name"]}
            preFilters={{ listStatus: { $in: TABS[tab].statuses } }}
            query={query}
            setQuery={setQuery}
            filters={filters}
            setFilters={setFilters}
            status="all"
            reload={reload}
            columns={[
              { name: "QC Template", value: "name", render: (l) => <Text as="span" fontWeight="semibold" data-testid={`qc-list-${l.name}`}>{l.name}</Text> },
              { name: "For", value: "stage", render: (l) => <Box><Text fontSize="sm">{forWords(l)}</Text><Text fontSize="xs" color="fg.subtle" noOfLines={2} maxW="18rem" whiteSpace="normal">{l.products?.length || l.clients?.length ? [...(l.products || []), ...(l.clients || [])].map((x) => x.name).join(", ") : l.categoryNames?.length ? l.categoryNames.join(", ") : "every other category"}</Text></Box> },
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
