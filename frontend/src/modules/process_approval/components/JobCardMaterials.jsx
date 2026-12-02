import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, AlertIcon, Badge, Box, Flex, IconButton, Input, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiCheck, FiEdit2, FiPlus, FiTrash2, FiX } from "react-icons/fi";
import apiClient from "../../../api/client";
import { CustomButton, CustomSelect } from "../../../shared/components/forms";
import { formatNumber } from "../../../shared/doc/format.js";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { mergeById, useRemoteSearch } from "../../../hooks/useRemoteSearch";
import LoadProblem from "../../../shared/doc/LoadProblem";

const PATH = "/job-card-generate";
const OPTIONS = `${PATH}/material-options`;
const blankForm = { itemId: "", quantity: "", remark: "" };
const refusal = (err, words) => err?.response?.data?.message || err?.message || words;
const itemLabel = (i) => `${i.name}${i.code ? ` (${i.code})` : ""}`;

/**
 * The Job Card's "Material for this job" (owner 2026-11-17): what the job uses. Paper and inks are calculated (the Job
 * Sheet, the PDF) and read only; everything else (film, foil, varnish, glue, plates, packing) is typed here while the
 * card is open: an item, a quantity in its stock unit and a remark. No process is chosen (owner 2026-11-23): a material goes
 * to the step its type is for (the Process Master). No stock figures: those are on its MR. A step that
 * uses a material with nothing typed is said at the top, and stops nothing.
 */
// allowed: the page lets it change now (Production Planning: in Edit, with no plan change unsaved); lockedWords say why not
export default function JobCardMaterials({ jobCardId, onChanged, titled = true, allowed = true, lockedWords = null }) {
  const { hasPermission } = usePermission();
  const { showError, showSuccess } = useCustomToast();
  const mayChange = hasPermission("jobcardgenerate_update");
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(blankForm);
  const [saving, setSaving] = useState(false);
  const [firstItems, setFirstItems] = useState([]);
  const { found, search, remember } = useRemoteSearch(OPTIONS, {}, 30);
  const items = useMemo(() => mergeById(firstItems, found), [firstItems, found]);

  const load = useCallback(async () => {
    if (!jobCardId) return;
    try {
      const res = await apiClient.get(`${PATH}/${jobCardId}/material-list`);
      setList(res?.data ?? null);
      setFailed(null);
    } catch (err) {
      // Said, with Try again: a refused or failed read is not "no material"
      setFailed(err);
    }
  }, [jobCardId]);

  useEffect(() => { load(); }, [load]);

  const editable = !!list?.editable && mayChange && allowed;
  useEffect(() => {
    if (!editable || firstItems.length) return;
    apiClient.get(OPTIONS).then((res) => setFirstItems(res?.data ?? [])).catch(() => {});
  }, [editable, firstItems.length]);

  const chosen = items.find((i) => String(i._id) === String(form.itemId));
  const close = () => { setAdding(false); setEditingId(null); setForm(blankForm); };

  const startAdd = () => { setEditingId(null); setForm(blankForm); setAdding(true); };
  const startEdit = (line) => {
    remember([{ _id: line.itemId, name: line.itemName, code: line.itemCode, uom: line.uom }]);
    setAdding(false);
    setEditingId(line._id ?? line.id);
    setForm({ itemId: line.itemId, quantity: String(line.quantity), remark: line.remark ?? "" });
  };

  const save = async () => {
    if (!form.itemId) return showError("Material not saved", "Choose the material from the list first.");
    if (!(Number(form.quantity) > 0)) return showError("Material not saved", "Type a quantity above 0.");
    setSaving(true);
    try {
      // No process chosen here (owner 2026-11-23): null, so the line follows its type, a process chosen before cleared
      const body = { itemId: form.itemId, quantity: form.quantity, remark: form.remark, operation: null };
      // A changed item takes its own unit; the same item keeps the line's unit
      const line = editingId ? list.lines.find((l) => (l._id ?? l.id) === editingId) : null;
      if (!line || line.itemId !== form.itemId) body.uom = chosen?.uom ?? "";
      const res = editingId
        ? await apiClient.put(`${PATH}/${jobCardId}/materials/${editingId}`, body)
        : await apiClient.post(`${PATH}/${jobCardId}/materials`, body);
      setList(res?.data ?? null);
      const what = `${chosen?.name ?? line?.itemName ?? "The material"}: ${formatNumber(Number(form.quantity))} ${chosen?.uom ?? line?.uom ?? ""}`.trim();
      showSuccess(editingId ? "Material changed" : "Material added", `${what} for this job.`);
      close();
      onChanged?.();
    } catch (err) {
      showError("Material not saved", refusal(err, "The material could not be saved."));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (line) => {
    setSaving(true);
    try {
      const res = await apiClient.delete(`${PATH}/${jobCardId}/materials/${line._id ?? line.id}`);
      setList(res?.data ?? null);
      showSuccess("Material removed", `${line.itemName} is no longer asked for this job.`);
      if (editingId === (line._id ?? line.id)) close();
      onChanged?.();
    } catch (err) {
      showError("Material not removed", refusal(err, "The material could not be removed."));
    } finally {
      setSaving(false);
    }
  };

  if (!list && failed) return <LoadProblem what="the material for this job" error={failed} onRetry={load} my={4} />;
  if (!list) return null;

  const formRow = (key) => (
    <Tr key={key} data-testid="job-material-form">
      <Td minW="260px">
        <CustomSelect isSearchable onSearch={search} placeholder="Search material" value={form.itemId} onChange={(e) => setForm((f) => ({ ...f, itemId: e.target.value }))}>
          {items.map((i) => <option key={i._id} value={i._id}>{itemLabel(i)}</option>)}
        </CustomSelect>
      </Td>
      <Td><Badge colorScheme="purple" variant="subtle">Entered</Badge></Td>
      <Td isNumeric minW="150px">
        <Flex align="center" gap={2} justify="flex-end">
          <Input size="sm" type="number" min="0" step="any" textAlign="right" maxW="110px" value={form.quantity} onChange={(e) => setForm((f) => ({ ...f, quantity: e.target.value }))} data-testid="job-material-quantity" />
          <Text fontSize="sm" minW="40px" textAlign="left">{chosen?.uom ?? ""}</Text>
        </Flex>
      </Td>
      <Td minW="180px">
        <Input size="sm" maxLength={200} placeholder="Optional" value={form.remark} onChange={(e) => setForm((f) => ({ ...f, remark: e.target.value }))} data-testid="job-material-remark" />
      </Td>
      <Td whiteSpace="nowrap">
        <IconButton size="sm" variant="ghost" colorScheme="green" icon={<FiCheck />} aria-label="Save" title="Save" onClick={save} isLoading={saving} data-testid="job-material-save" />
        <IconButton size="sm" variant="ghost" icon={<FiX />} aria-label="Cancel" title="Cancel" onClick={close} isDisabled={saving} />
      </Td>
    </Tr>
  );

  return (
    <Box w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} my={4} overflowX="auto" data-testid="job-materials">
      {titled && <Text fontSize="sm" fontWeight="600" mb={2}>Material for this job</Text>}
      {failed && <LoadProblem what="the material again" error={failed} onRetry={load} mb={2} />}
      {!allowed && lockedWords && list.editable && mayChange && <Text fontSize="sm" color="orange.600" mb={2} data-testid="job-material-locked">{lockedWords}</Text>}
      {list.warnings?.map((w) => (
        <Alert key={w} status="warning" variant="subtle" borderRadius="md" py={2} mb={2} fontSize="sm" data-testid="job-material-warning">
          <AlertIcon boxSize="14px" />{w}
        </Alert>
      ))}
      <Table size="sm">
        <Thead>
          <Tr><Th>Item</Th><Th>From</Th><Th isNumeric>Quantity</Th><Th>Remark</Th>{editable && <Th w="90px" />}</Tr>
        </Thead>
        <Tbody>
          {list.lines.map((l, i) => {
            const id = l._id ?? l.id;
            if (editable && id && editingId === id) return formRow(id);
            return (
              <Tr key={id ?? `calc-${i}`} data-testid="job-material">
                <Td>
                  {l.itemName}<Text as="span" fontSize="xs" color="fg.subtle"> · {l.itemCode}</Text>
                  {l.inactive && <Badge ml={2} colorScheme="red" variant="subtle">Inactive</Badge>}
                </Td>
                <Td><Badge colorScheme={l.from === "entered" ? "purple" : "gray"} variant="subtle">{l.from === "entered" ? "Entered" : "Calculated"}</Badge></Td>
                <Td isNumeric>{formatNumber(l.quantity)} {l.uom}</Td>
                <Td color="fg.subtle">{l.remark || "-"}</Td>
                {editable && (
                  <Td whiteSpace="nowrap">
                    {l.from === "entered" && (
                      <>
                        <IconButton size="sm" variant="ghost" icon={<FiEdit2 />} aria-label={`Change ${l.itemName}`} title="Change" onClick={() => startEdit(l)} isDisabled={saving} data-testid="job-material-edit" />
                        <IconButton size="sm" variant="ghost" colorScheme="red" icon={<FiTrash2 />} aria-label={`Remove ${l.itemName}`} title="Remove" onClick={() => remove(l)} isDisabled={saving} data-testid="job-material-remove" />
                      </>
                    )}
                  </Td>
                )}
              </Tr>
            );
          })}
          {editable && adding && formRow("new")}
        </Tbody>
      </Table>
      {editable && !adding && !editingId && (
        <CustomButton mt={2} size="sm" variant="outline" leftIcon={<FiPlus />} onClick={startAdd} data-testid="job-material-add">Add material</CustomButton>
      )}
    </Box>
  );
}
