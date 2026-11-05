/**
 * Add / edit one item's reorder level (Stock › Buying List › All reorder levels, the item stock page). The item is picked
 * as on the MR form: paper and ink / chemicals from their masters (searched on the server), other items by name with
 * the unit their stock is kept in. Quantities are in the item's STOCK unit (the server checks it: paper in Sheets, an
 * ink in its unit); one rule per item for the whole factory (a second one is refused with the level it already has).
 */
import { useEffect, useMemo, useState } from "react";
import {
  Button, FormControl, FormErrorMessage, FormHelperText, FormLabel, HStack, Input, Modal, ModalBody, ModalCloseButton,
  ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Text,
} from "@chakra-ui/react";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import { getErrorMessage } from "../../../../api/query";
import { ITEM_TYPES } from "../../utils/materialRequisition";
import useInventoryEnums from "../../hooks/useInventoryEnums";
import { inkLabel, inkShortName, paperLabel, paperShortName } from "../mr/mrForm";

const EMPTY = { itemType: "paper", item: "", itemName: "", unit: "", reorderLevel: "", reorderQty: "", leadTimeDays: "7" };
const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");
/** The stock unit a master keeps (paper: Sheets; ink: its stock unit, else its unit symbol) */
const masterUnit = (itemType, m) => (itemType === "paper" ? m?.stockUom || "Sheets" : m?.stockUom || m?.unitSymbol || "Kg");

/**
 * @param {Object} props
 *   rule      the rule to edit (null: a new one)
 *   preset    a new rule's item, e.g. from the item stock page: { itemType, item, itemName, unit }
 *   onSave    async (payload) => void; a thrown error is shown in the dialog
 */
export default function ReorderRuleDialog({ isOpen, onClose, rule = null, preset = null, onSave }) {
  const { unitOptions } = useInventoryEnums();
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = !!rule;
  const fixedItem = editing || !!preset?.itemName;

  useEffect(() => {
    if (!isOpen) return;
    setError("");
    const from = rule || preset || {};
    setForm({
      ...EMPTY,
      itemType: from.itemType || "paper",
      item: idOf(from.item),
      itemName: from.itemName || "",
      unit: from.unit || "",
      reorderLevel: rule ? String(rule.reorderLevel) : "",
      reorderQty: rule ? String(rule.reorderQty) : "",
      leadTimeDays: rule ? String(rule.leadTimeDays ?? 7) : "7",
    });
  }, [isOpen, rule, preset]);

  const isMasterType = form.itemType === "paper" || form.itemType === "ink";
  const { data: pages, loading } = useMultipleDropdowns({
    papers: { endpoint: "/paper", params: { status: 1 } },
    inks: { endpoint: "/ink-and-chemical", params: { status: 1, limit: 100 } },
  }, { enabled: isOpen && !fixedItem });
  const { found: foundPapers, search: searchPapers } = useRemoteSearch("/paper/dropdown");
  const { found: foundInks, search: searchInks } = useRemoteSearch("/ink-and-chemical/dropdown");
  const papers = useMemo(() => mergeById(pages.papers || [], foundPapers), [pages.papers, foundPapers]);
  const inks = useMemo(() => mergeById(pages.inks || [], foundInks), [pages.inks, foundInks]);
  const masters = form.itemType === "paper" ? papers : inks;

  const set = (field, value) => { setForm((f) => ({ ...f, [field]: value })); setError(""); };
  const pickMaster = (value) => {
    const m = masters.find((x) => String(x._id) === String(value));
    if (!m) return;
    setForm((f) => ({
      ...f,
      item: String(m._id),
      itemName: form.itemType === "paper" ? paperShortName(m) : inkShortName(m),
      unit: masterUnit(form.itemType, m),
    }));
    setError("");
  };

  const save = async () => {
    const level = Number(form.reorderLevel);
    const qty = Number(form.reorderQty);
    if (!form.item && !form.itemName.trim()) return setError(isMasterType ? "Choose the item." : "Type the item's name.");
    if (!isMasterType && !form.unit) return setError("Choose the unit the item is stocked in.");
    if (!(level > 0)) return setError("Reorder level must be more than 0.");
    if (!(qty > 0)) return setError("Reorder quantity must be more than 0.");
    const lead = form.leadTimeDays === "" ? 7 : Number(form.leadTimeDays);
    if (!Number.isInteger(lead) || lead < 0 || lead > 365) return setError("Lead time is a whole number of days from 0 to 365.");
    const payload = {
      reorderLevel: level, reorderQty: qty, leadTimeDays: lead,
      // A rule's item is not changed by an edit (delete it and add another one instead)
      ...(editing ? {} : {
        itemType: form.itemType,
        ...(form.item ? { item: form.item } : { itemName: form.itemName.trim(), unit: form.unit }),
      }),
    };
    setSaving(true);
    try {
      await onSave(payload);
      onClose();
    } catch (e) {
      setError(getErrorMessage(e, "Could not save the reorder level"));
    } finally {
      setSaving(false);
    }
  };

  const unit = form.unit || (isMasterType ? (form.itemType === "paper" ? "Sheets" : "") : "");
  return (
    <Modal isOpen={isOpen} onClose={() => !saving && onClose()} size="lg">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">{editing ? `Reorder level of ${rule.itemName}` : "Add reorder level"}</ModalHeader>
        <ModalCloseButton isDisabled={saving} />
        <ModalBody>
          <SimpleGrid columns={{ base: 1, md: 2 }} spacing={3}>
            <FormControl>
              <FormLabel fontSize="xs" mb={1}>Item type</FormLabel>
              <Select size="sm" value={form.itemType} isDisabled={fixedItem} onChange={(e) => setForm({ ...EMPTY, itemType: e.target.value, reorderLevel: form.reorderLevel, reorderQty: form.reorderQty, leadTimeDays: form.leadTimeDays })} aria-label="Item type">
                {ITEM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </FormControl>
            <FormControl>
              <FormLabel fontSize="xs" mb={1}>Item</FormLabel>
              {fixedItem ? (
                <Text fontSize="sm" pt={1} fontWeight="medium">{form.itemName}</Text>
              ) : isMasterType ? (
                <CustomSelect
                  placeholder={form.itemType === "paper" ? "Select paper" : "Select ink / chemical"}
                  value={form.item}
                  onChange={(e) => pickMaster(e.target.value)}
                  isSearchable
                  onSearch={form.itemType === "paper" ? searchPapers : searchInks}
                  isLoading={loading}
                  size="sm"
                  aria-label="Item"
                >
                  {masters.map((m) => <option key={m._id} value={String(m._id)}>{form.itemType === "paper" ? paperLabel(m) : inkLabel(m)}</option>)}
                </CustomSelect>
              ) : (
                <Input size="sm" value={form.itemName} placeholder="Item name" aria-label="Item name" onChange={(e) => set("itemName", e.target.value)} />
              )}
            </FormControl>
            <FormControl>
              <FormLabel fontSize="xs" mb={1}>Stock unit</FormLabel>
              {isMasterType || fixedItem ? (
                <Text fontSize="sm" pt={1}>{unit || "—"}</Text>
              ) : (
                <Select size="sm" value={form.unit} placeholder="Unit" aria-label="Unit" onChange={(e) => set("unit", e.target.value)}>
                  {unitOptions(form.itemType, form.unit).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                </Select>
              )}
              <FormHelperText fontSize="xs">Levels are in the unit the stock is kept in.</FormHelperText>
            </FormControl>
            <FormControl>
              <FormLabel fontSize="xs" mb={1}>Lead time (days)</FormLabel>
              <Input size="sm" type="number" min={0} max={365} value={form.leadTimeDays} aria-label="Lead time" onChange={(e) => set("leadTimeDays", e.target.value)} onWheel={(e) => e.currentTarget.blur()} />
              <FormHelperText fontSize="xs">The MR&apos;s Required by is today + the longest lead time.</FormHelperText>
            </FormControl>
            <FormControl isRequired>
              <FormLabel fontSize="xs" mb={1}>Reorder level{unit ? ` (${unit})` : ""}</FormLabel>
              <Input size="sm" type="number" min={0} value={form.reorderLevel} aria-label="Reorder level" onChange={(e) => set("reorderLevel", e.target.value)} onWheel={(e) => e.currentTarget.blur()} />
              <FormHelperText fontSize="xs">Low when the projected stock is at or below it.</FormHelperText>
            </FormControl>
            <FormControl isRequired>
              <FormLabel fontSize="xs" mb={1}>Reorder quantity{unit ? ` (${unit})` : ""}</FormLabel>
              <Input size="sm" type="number" min={0} value={form.reorderQty} aria-label="Reorder quantity" onChange={(e) => set("reorderQty", e.target.value)} onWheel={(e) => e.currentTarget.blur()} />
              <FormHelperText fontSize="xs">What to buy; more when even that stays at or below the level.</FormHelperText>
            </FormControl>
          </SimpleGrid>
          <FormControl isInvalid={!!error} mt={3}>
            {error && <FormErrorMessage fontSize="sm">{error}</FormErrorMessage>}
          </FormControl>
        </ModalBody>
        <ModalFooter>
          <HStack spacing={2}>
            <Button size="sm" variant="ghost" onClick={onClose} isDisabled={saving}>Cancel</Button>
            <Button size="sm" colorScheme="blue" onClick={save} isLoading={saving}>Save</Button>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
