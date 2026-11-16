import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import {
  Box, Button, Checkbox, Flex, FormControl, FormLabel, Grid, IconButton, Input, Menu, MenuButton, MenuItemOption, MenuList, MenuOptionGroup, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Skeleton, Text,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection, ErpStatusFilter, IndicatorPill } from "../../../shared/erp";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const blankRow = () => ({ parameter: "", numeric: false, min: "", max: "", unit: "", expected: "", whenOperations: [] });

/** One check list made or changed (ERPNext: the Quality Inspection Template form): who it is for, and its parameters */
function CheckListDialog({ list, form, onClose, onSave, onActive, busy }) {
  const [v, setV] = useState(() => (list ? {
    name: list.name, stage: list.stage, operation: list.operation ?? "", categoryIds: list.categoryIds ?? [],
    parameters: list.parameters.map((p) => ({ parameter: p.parameter, numeric: p.numeric, min: p.min ?? "", max: p.max ?? "", unit: p.unit ?? "", expected: p.expected ?? "", whenOperations: p.whenOperations ?? [] })),
  } : { name: "", stage: "final", operation: "", categoryIds: [], parameters: [blankRow()] }));
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }));
  const setRow = (i, k, val) => setV((x) => ({ ...x, parameters: x.parameters.map((p, n) => (n === i ? { ...p, [k]: val } : p)) }));
  const pick = (id) => set("categoryIds", v.categoryIds.includes(id) ? v.categoryIds.filter((c) => c !== id) : [...v.categoryIds, id]);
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
                  <MenuButton as={Button} size="sm" variant="outline" w="100%" fontWeight="normal" textAlign="left" aria-label={`Only when the job has ${i + 1}`}>
                    <Text noOfLines={1} fontSize="xs">{(p.whenOperations || []).length ? p.whenOperations.map((k) => form.operations.find((o) => o.key === k)?.label || k).join(", ") : "Every job"}</Text>
                  </MenuButton>
                  <MenuList maxH="16rem" overflowY="auto" zIndex="popover">
                    <MenuOptionGroup type="checkbox" value={p.whenOperations || []} onChange={(val) => setRow(i, "whenOperations", Array.isArray(val) ? val : [val])}>
                      {form.operations.map((o) => <MenuItemOption key={o.key} value={o.key} fontSize="sm">{o.label}</MenuItemOption>)}
                    </MenuOptionGroup>
                  </MenuList>
                </Menu>
              </FormControl>
              <IconButton aria-label={`Remove parameter ${i + 1}`} icon={<span aria-hidden>×</span>} size="sm" variant="ghost" onClick={() => set("parameters", v.parameters.filter((_, n) => n !== i))} />
            </Grid>
          ))}
          <Button size="xs" variant="ghost" onClick={() => set("parameters", [...v.parameters, blankRow()])}>+ Add parameter</Button>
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

/**
 * QC Check Lists (backend/docs/erpnext-gap-review.md Q1, J5; ERPNext: Quality Inspection Template): what the final
 * check asks of each category's finished goods, and what a step's in-process check asks. A list opens its form
 */
export default function QcCheckLists() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("jobcardgenerate_update");
  const { busy, act } = useDocAction();
  const [lists, setLists] = useState(null);
  const [form, setForm] = useState(null);
  const [stage, setStage] = useState("all");
  const [open, setOpen] = useState(null);
  const read = useCallback(() => {
    apiClient.get("/qc-check-lists?all=true").then((res) => setLists(res.data)).catch(() => setLists([]));
  }, []);
  useEffect(() => {
    read();
    apiClient.get("/qc-check-lists/form").then((res) => setForm(res.data)).catch(() => setForm({ categories: [], operations: [] }));
  }, [read]);
  const save = async (body) => {
    const target = open === "new" ? null : open;
    const done = await act(() => (target ? apiClient.post(`/qc-check-lists/${target._id ?? target.id}`, body) : apiClient.post("/qc-check-lists", body)), `${body.name} saved`, "Not saved");
    if (done) { setOpen(null); read(); }
  };
  const setActive = async (l, active) => {
    if (await act(() => apiClient.post(`/qc-check-lists/${l._id ?? l.id}/active`, { active }), active ? `${l.name} is in use again` : `${l.name} is taken off`, "Not changed")) { setOpen(null); read(); }
  };
  const shown = (lists ?? []).filter((l) => stage === "all" || l.stage === stage);
  const count = (s) => (lists ?? []).filter((l) => l.stage === s && l.active).length;
  const forWords = (l) => `${l.stage === "final" ? "Final check" : `In process: ${l.operationLabel}`} · ${l.categoryNames.length ? l.categoryNames.join(", ") : "every other category"}`;
  return (
    <Box bg="bg.subtle" minH="100%" data-testid="qc-check-lists">
      <Helmet><title>QC Check Lists | Parthoffset</title></Helmet>
      <ErpPageHead title="QC Check Lists" subtitle="What each check asks: the final check of a category's finished goods, or a step's in-process check"
        primary={mayChange && form ? { label: "New check list", onClick: () => setOpen("new") } : undefined}
        more={[{ label: "FG Quality Checks", onClick: () => navigate("/admin/manufacturing/quality") }, { label: "Operation Cards", onClick: () => navigate("/admin/manufacturing/operation-cards") }, { label: "Reload", onClick: read }]} busy={busy} />
      <Flex gap={6} px={{ base: 3, md: 5 }} py={4} direction={{ base: "column", lg: "row" }} align="start">
        <Box flex="1" minW={0} w="100%">
          <ErpCard>
            <Flex px={{ base: 3, md: 5 }} pt={4} gap={3} align="center" wrap="wrap">
              <ErpStatusFilter testId="qc-lists-for" label="For" items={[
                { key: "all", label: "All", active: stage === "all", onClick: () => setStage("all"), count: (lists ?? []).length },
                { key: "final", label: "Final check", active: stage === "final", onClick: () => setStage("final"), count: count("final") },
                { key: "in_process", label: "In process", active: stage === "in_process", onClick: () => setStage("in_process"), count: count("in_process") },
              ]} />
              <Text fontSize="xs" color="fg.subtle">With no list for a category, the final check asks the default carton checks, judged by hand.</Text>
            </Flex>
            <ErpSection title="Check lists">
              {!lists ? <Skeleton h="80px" /> : (
                <ErpGrid testId="qc-lists" rows={shown} rowKey={(l) => l._id ?? l.id} onRowClick={mayChange && form ? (l) => setOpen(l) : undefined}
                  empty={stage === "in_process" ? "No in-process check list yet: New check list, For: an in-process check" : "No check list yet: New check list makes the first"} columns={[
                    { key: "name", label: "Check list", render: (l) => <><Text fontSize="sm" fontWeight="medium">{l.name}</Text><Text fontSize="xs" color="fg.subtle">{forWords(l)}</Text></> },
                    { key: "params", label: "Asks", render: (l) => <Text fontSize="xs" color="fg.muted" noOfLines={2}>{l.parameters.map((p) => `${p.parameter} (${p.spec}${p.whenOperations?.length ? `; only with ${p.whenOperations.map((k) => form?.operations?.find((o) => o.key === k)?.label || k).join("/")}` : ""})`).join(" · ")}</Text> },
                    { key: "status", label: "", render: (l) => <IndicatorPill label={l.active ? "In use" : "Taken off"} color={l.active ? "green" : "gray"} /> },
                  ]} />
              )}
            </ErpSection>
          </ErpCard>
        </Box>
      </Flex>
      {open && form && <CheckListDialog list={open === "new" ? null : open} form={form} onClose={() => setOpen(null)} onSave={save} onActive={setActive} busy={busy} />}
    </Box>
  );
}
