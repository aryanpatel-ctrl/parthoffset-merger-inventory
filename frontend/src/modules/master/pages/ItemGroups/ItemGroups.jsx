import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Badge, Box, Button, Checkbox, Flex, FormControl, HStack, Input, Select, Skeleton, Table, Tbody, Td, Text, Textarea, Th, Thead, Tr,
} from "@chakra-ui/react";
import { FiChevronDown, FiChevronRight } from "react-icons/fi";
import { useQueryClient } from "@tanstack/react-query";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { ErpCard, ErpPageHead, ErpStatusFilter } from "../../../../shared/erp";
import ErpDialog from "../../../../shared/erp/ErpDialog";
import { CustomFormLabel } from "../../../../shared/components/forms";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";
import useItemMasterOptions, { ITEM_MASTER_KEY } from "../../hooks/useItemMasterOptions";
import MasterHistory from "../../components/MasterHistory";
import { TaxesGrid, taxesBody, taxesFrom } from "../../components/ItemMasterFields";

const PATH = "/inventory/item-groups";
const LINE = "border.default";
const WORDS = { itemGroupName: "Item Group Name", isGroup: "Is Group", hsnCode: "HSN", itemType: "Item type", parentItemGroup: "Parent Item Group", defaults: "Item Group Defaults", taxes: "Taxes", disabled: "Disabled" };

/**
 * ERPNext's Item Group Defaults grid: one row per company, its default store (a store of that company where stock is
 * kept), default supplier and default buying price list, chosen from GET item-groups/default-choices
 */
function DefaultsGrid({ rows, onChange, choices, choicesError }) {
  const org = choices?.companies || [];
  const lists = choices?.priceLists || [];
  const set = (i, key, v) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v, ...(key === "company" ? { defaultWarehouse: "" } : {}) } : r)));
  const storesOf = (companyId) => (choices?.stores || []).filter((l) => l.companyId === companyId).map((l) => ({ _id: l._id, label: `${l.name} (${l.plantName})` }));
  return (
    <Box data-testid="item-group-defaults">
      <CustomFormLabel>Item Group Defaults</CustomFormLabel>
      {choicesError && <Text fontSize="xs" color="orange.600" mb={1}>{choicesError}</Text>}
      <Table size="sm" borderWidth="1px" borderColor="gray.200">
        <Thead bg="gray.50"><Tr>{["Company", "Default Warehouse", "Default Supplier", "Default Price List", ""].map((h) => <Th key={h} fontSize="0.7rem">{h}</Th>)}</Tr></Thead>
        <Tbody>
          {rows.length === 0 && <Tr><Td colSpan={5} fontSize="xs" color="gray.500">No rows</Td></Tr>}
          {rows.map((r, i) => (
            <Tr key={i}>
              <Td minW="140px">
                <Select size="xs" aria-label={`Company ${i + 1}`} value={r.company} onChange={(e) => set(i, "company", e.target.value)}>
                  <option value="">Select</option>
                  {r.company && !org.some((c) => c._id === r.company) && <option value={r.company}>Its company</option>}
                  {org.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                </Select>
              </Td>
              <Td minW="160px">
                <Select size="xs" aria-label={`Default Warehouse ${i + 1}`} value={r.defaultWarehouse} onChange={(e) => set(i, "defaultWarehouse", e.target.value)}>
                  <option value="">None</option>
                  {r.defaultWarehouse && !storesOf(r.company).some((l) => l._id === r.defaultWarehouse) && <option value={r.defaultWarehouse}>Its store</option>}
                  {storesOf(r.company).map((l) => <option key={l._id} value={l._id}>{l.label}</option>)}
                </Select>
              </Td>
              <Td minW="240px">
                <Select size="xs" aria-label={`Default Supplier ${i + 1}`} value={r.defaultSupplier} onChange={(e) => set(i, "defaultSupplier", e.target.value)}>
                  <option value="">None</option>
                  {r.defaultSupplier && !(choices?.suppliers || []).some((x) => x._id === r.defaultSupplier) && <option value={r.defaultSupplier}>Its supplier (inactive)</option>}
                  {(choices?.suppliers || []).map((x) => <option key={x._id} value={x._id}>{x.name}{x.code ? ` (${x.code})` : ""}</option>)}
                </Select>
              </Td>
              <Td minW="140px">
                <Select size="xs" aria-label={`Default Price List ${i + 1}`} value={r.defaultPriceList} onChange={(e) => set(i, "defaultPriceList", e.target.value)}>
                  <option value="">None</option>
                  {r.defaultPriceList && !lists.some((l) => l._id === r.defaultPriceList) && <option value={r.defaultPriceList}>Its price list (disabled)</option>}
                  {lists.map((l) => <option key={l._id} value={l._id}>{l.priceListName}</option>)}
                </Select>
              </Td>
              <Td><Button size="xs" variant="ghost" colorScheme="red" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</Button></Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
      <Button mt={1} size="xs" variant="outline" onClick={() => onChange([...rows, { company: "", defaultWarehouse: "", defaultSupplier: "", defaultPriceList: "" }])}>Add Row</Button>
      <Text fontSize="xs" color="gray.600" mt={1}>Its items are received into the store when their storage policy names none; a PO drafted from an MR asks the supplier; a PO line's rate starts from the price list when the supplier has none.</Text>
    </Box>
  );
}

/**
 * Master › Item Group (ERPNext: Item Group, a tree, with its Item Group Defaults and Taxes; report 2026-12-01): the
 * company's own classification of its items (Paper › Board › FBB › WFBB) beside the item type the platform reads. One
 * tree under All Item Groups; a group right under it says its item type, every group under that is of the same type; a
 * group with Is Group has groups under it. Each row: expand / collapse, Add child (a group only), Edit (name, HSN, Is
 * Group, defaults, taxes), Move (under another group of its type, never under itself or its own branch), Disable /
 * Enable, its history. All Item Groups is never edited, moved or disabled. Rights: itemGroup_read, _create, _update
 */
export default function ItemGroups() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const queryClient = useQueryClient();
  const { options: enumOptions } = useInventoryEnums();
  const itemTypes = enumOptions("itemTypes");
  const mayAdd = hasPermission("itemGroup_create");
  const mayChange = hasPermission("itemGroup_update");
  const { options: hsnOptions } = useItemMasterOptions("hsn");
  const [rows, setRows] = useState(null);
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [closed, setClosed] = useState(() => new Set());
  const [dialog, setDialog] = useState(null); // { mode: add|edit|move|status|history, row, form }
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState(null);
  const [choicesError, setChoicesError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get(PATH);
      setRows(Array.isArray(res?.data) ? res.data : []);
    } catch (err) {
      setRows([]);
      showError("Could not load", err.response?.data?.message || err.message || "Could not read the item groups");
    }
  }, [showError]);
  useEffect(() => { load(); }, [load]);
  // The companies, their stores, the suppliers and buying price lists, for the defaults grid (read when a group is edited)
  const loadOrg = useCallback(() => {
    if (choices) return;
    apiClient.get(`${PATH}/default-choices`)
      .then((res) => setChoices(res?.data || {}))
      .catch((err) => { setChoices({}); setChoicesError(err.response?.data?.message || "The defaults' choices could not be read: the defaults keep what they have"); });
  }, [choices]);

  const types = useMemo(() => [...new Map((rows || []).filter((r) => r.depth === 1 && r.itemType).map((r) => [r.itemType, { key: r.itemType, label: r.itemTypeLabel }])).values()], [rows]);
  const byId = useMemo(() => new Map((rows || []).map((r) => [r._id, r])), [rows]);
  const parentOf = (r) => (r.parentItemGroupId ? byId.get(r.parentItemGroupId) : null);
  // A row is shown when every group above it is open; a search shows the matches and the groups above them
  const shown = useMemo(() => {
    const all = (rows || []).filter((r) => !type || r.root || r.itemType === type);
    const q = search.trim().toLowerCase();
    const up = (r) => (r.parentItemGroupId ? byId.get(r.parentItemGroupId) : null);
    if (q) {
      const keep = new Set();
      for (const r of all) {
        if (!r.itemGroupName.toLowerCase().includes(q)) continue;
        for (let at = r; at; at = up(at)) keep.add(at._id);
      }
      return all.filter((r) => keep.has(r._id));
    }
    return all.filter((r) => {
      for (let at = up(r); at; at = up(at)) if (closed.has(at._id)) return false;
      return true;
    });
  }, [rows, type, search, byId, closed]);

  // The branch of a group (itself and every group under it): never a group's new parent
  const branchOf = (id) => {
    const out = new Set([id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of rows || []) if (r.parentItemGroupId && out.has(r.parentItemGroupId) && !out.has(r._id)) { out.add(r._id); grew = true; }
    }
    return out;
  };
  // Under a group of its own item type, or right under the root (it keeps its type)
  const parentsFor = (row) => (rows || []).filter((r) => r.isGroup && !r.disabled && (r.root || r.itemType === row.itemType) && !branchOf(row._id).has(r._id));
  const pathOf = (r) => [...(r.path || []), r.itemGroupName].join(" › ");

  const toggle = (id) => setClosed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const open = async (mode, row) => {
    if (mode === "add") {
      setDialog({ mode, row, form: { itemGroupName: "", isGroup: false, hsnCode: "", itemType: row.root ? "" : row.itemType, parentItemGroup: row._id, defaults: [], taxes: [] } });
      return;
    }
    const form = { itemGroupName: row.itemGroupName, isGroup: row.isGroup, hsnCode: row.hsnCode || "", parentItemGroup: row.parentItemGroupId, reason: "", defaults: [], taxes: [] };
    setDialog({ mode, row, form, history: null, loading: mode === "edit" || mode === "history" });
    if (mode === "edit") loadOrg();
    if (mode === "edit" || mode === "history") {
      try {
        const res = await apiClient.get(`${PATH}/${row._id}`);
        const d = res.data || {};
        setDialog((x) => (x ? {
          ...x, loading: false, history: d.history || [],
          form: { ...x.form, taxes: taxesFrom(d.taxes), defaults: (d.defaults || []).map((r) => ({ company: r.companyId || "", defaultWarehouse: r.defaultWarehouseId || "", defaultSupplier: r.defaultSupplierId || "", defaultPriceList: r.defaultPriceListId || "" })) },
        } : x));
      } catch (err) {
        setDialog(null);
        showError("Could not open", err.response?.data?.message || err.message || "Could not read the item group");
      }
    }
  };
  const set = (k, v) => setDialog((d) => ({ ...d, form: { ...d.form, [k]: v } }));

  const send = async (action, title, words) => {
    setBusy(true);
    try {
      await action();
      showSuccess(title, words);
      setDialog(null);
      queryClient.invalidateQueries({ queryKey: ITEM_MASTER_KEY });
      await load();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the item group");
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    const { mode, row, form } = dialog;
    const defaults = form.defaults.filter((d) => d.company).map((d) => ({ company: d.company, defaultWarehouse: d.defaultWarehouse || null, defaultSupplier: d.defaultSupplier || null, defaultPriceList: d.defaultPriceList || null }));
    if (mode === "add") {
      return send(() => apiClient.post(PATH, { itemGroupName: form.itemGroupName, parentItemGroup: form.parentItemGroup, isGroup: form.isGroup, ...(row.root ? { itemType: form.itemType } : {}), hsnCode: form.hsnCode || null, taxes: taxesBody(form.taxes) }),
        "Added", `${form.itemGroupName} added under ${row.itemGroupName}`);
    }
    if (mode === "move") return send(() => apiClient.put(`${PATH}/${row._id}`, { parentItemGroup: form.parentItemGroup, reason: form.reason || null }), "Moved", `${row.itemGroupName} moved under ${byId.get(form.parentItemGroup)?.itemGroupName ?? "the chosen group"}`);
    if (mode === "status") return send(() => apiClient.post(`${PATH}/${row._id}/disabled`, { disabled: !row.disabled, reason: form.reason || null }), "Saved", `${row.itemGroupName} is ${row.disabled ? "enabled" : "disabled"}`);
    return send(() => apiClient.put(`${PATH}/${row._id}`, {
      itemGroupName: form.itemGroupName, isGroup: form.isGroup, hsnCode: form.hsnCode || null, defaults, taxes: taxesBody(form.taxes), reason: form.reason || null,
    }), "Saved", `${form.itemGroupName} saved`);
  };

  const problems = (() => {
    if (!dialog) return [];
    const { mode, form, row } = dialog;
    if ((mode === "add" || mode === "edit") && !form.itemGroupName.trim()) return ["Give the group a name"];
    if (mode === "add" && row.root && !form.itemType) return ["Say its item type (a group right under All Item Groups has one)"];
    if (mode === "move" && (!form.parentItemGroup || form.parentItemGroup === row.parentItemGroupId)) return ["Choose the group it goes under"];
    if (mode === "edit" && form.defaults.some((d) => !d.company)) return ["Each defaults row names its company"];
    return [];
  })();

  const titles = dialog ? {
    add: `Add a group under ${dialog.row.itemGroupName}`, edit: `Item Group ${dialog.row.itemGroupName}`, move: `Move ${dialog.row.itemGroupName}`,
    status: `${dialog.row.disabled ? "Enable" : "Disable"} ${dialog.row.itemGroupName}`, history: `${dialog.row.itemGroupName}: history`,
  } : {};
  const prompts = {
    add: "A group with Is Group ticked can have groups under it. Items of its item type can go in any of its groups.",
    edit: "Its HSN is the default of a new item in it; its taxes give the GST of its items that have none of their own (and of the groups under it).",
    move: "It moves with every group and item under it, and keeps its item type.",
    status: dialog?.row.disabled ? "New items and groups may go in it again." : "No new item or group goes in it. What is in it stays.",
  };

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="item-groups">
      <Helmet><title>Item Group | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Item Group" subtitle="How the company groups its items: one tree under All Item Groups" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        <Flex gap={3} mb={3} wrap="wrap" align="center">
          <ErpStatusFilter label="Item type" testId="item-group-types" items={[{ key: "", label: "All", active: !type, onClick: () => setType("") }, ...types.map((t) => ({ ...t, active: type === t.key, onClick: () => setType(t.key) }))]} />
          <Input size="sm" maxW="260px" bg="white" placeholder="Search a group" aria-label="Search a group" value={search} onChange={(e) => setSearch(e.target.value)} />
        </Flex>
        <ErpCard overflowX="auto">
          {!rows ? <Skeleton h="160px" m={4} /> : (
            <Table size="sm" data-testid="item-group-tree">
              <Thead bg="bg.subtle">
                <Tr>
                  {["Item Group Name", "Item type", "Is Group", "HSN", "Items", "Status", ""].map((h) => <Th key={h} color="fg.subtle" fontWeight="medium" textTransform="none" fontSize="xs" letterSpacing="normal" borderColor={LINE}>{h}</Th>)}
                </Tr>
              </Thead>
              <Tbody>
                {shown.length === 0 && <Tr><Td colSpan={7} textAlign="center" color="fg.subtle" py={6} borderColor={LINE}>No group matches</Td></Tr>}
                {shown.map((r) => (
                  <Tr key={r._id} data-testid={`item-group-${r.itemGroupName}`} opacity={r.disabled ? 0.6 : 1}>
                    <Td borderColor={LINE}>
                      <HStack spacing={1} pl={`${r.depth * 20}px`}>
                        {r.children > 0 && !search ? (
                          <Box as="button" type="button" aria-label={closed.has(r._id) ? `Open ${r.itemGroupName}` : `Close ${r.itemGroupName}`} onClick={() => toggle(r._id)} color="fg.subtle">
                            {closed.has(r._id) ? <FiChevronRight /> : <FiChevronDown />}
                          </Box>
                        ) : <Box w="16px" />}
                        <Text fontSize="sm" fontWeight={r.depth < 2 ? "semibold" : "normal"}>{r.itemGroupName}</Text>
                        {r.root && <Badge fontSize="0.6rem" colorScheme="blue" variant="subtle">Root</Badge>}
                      </HStack>
                    </Td>
                    <Td fontSize="sm" borderColor={LINE}>{r.itemTypeLabel || "-"}</Td>
                    <Td fontSize="sm" borderColor={LINE}>{r.isGroup ? "Yes" : "-"}</Td>
                    <Td fontSize="sm" borderColor={LINE}>{r.hsnCode || "-"}</Td>
                    <Td fontSize="sm" borderColor={LINE}>{r.items}</Td>
                    <Td fontSize="sm" borderColor={LINE}>{r.disabled ? "Disabled" : "Enabled"}</Td>
                    <Td borderColor={LINE}>
                      <HStack spacing={1} justify="flex-end">
                        {mayAdd && r.isGroup && !r.disabled && <Button size="xs" variant="secondary" onClick={() => open("add", r)}>Add child</Button>}
                        {mayChange && !r.root && <Button size="xs" variant="secondary" onClick={() => open("edit", r)}>Edit</Button>}
                        {mayChange && !r.root && <Button size="xs" variant="secondary" onClick={() => open("move", r)}>Move</Button>}
                        {mayChange && !r.root && <Button size="xs" variant="secondary" onClick={() => open("status", r)}>{r.disabled ? "Enable" : "Disable"}</Button>}
                        {!r.root && <Button size="xs" variant="ghost" onClick={() => open("history", r)}>History</Button>}
                      </HStack>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          )}
        </ErpCard>
      </Box>

      {dialog && (
        <ErpDialog isOpen title={titles[dialog.mode]} prompt={prompts[dialog.mode]} onClose={() => setDialog(null)} onSave={save} busy={busy} problems={problems} size={dialog.mode === "edit" ? "4xl" : "lg"}
          showSave={dialog.mode !== "history"} saveDisabled={dialog.mode === "history" || dialog.loading} saveLabel={dialog.mode === "status" ? (dialog.row.disabled ? "Enable" : "Disable") : dialog.mode === "move" ? "Move" : "Save"} testId="item-group-dialog">
          {(tried) => {
            const { mode, form, row } = dialog;
            if (dialog.loading) return <Skeleton h="60px" />;
            if (mode === "history") return <MasterHistory history={dialog.history} words={WORDS} />;
            if (mode === "status" || mode === "move") {
              return (
                <Box display="grid" gap={3}>
                  {mode === "move" && (
                    <FormControl isRequired isInvalid={tried && problems.length > 0}>
                      <CustomFormLabel>Parent Item Group</CustomFormLabel>
                      <Select size="sm" aria-label="Parent Item Group" value={form.parentItemGroup || ""} onChange={(e) => set("parentItemGroup", e.target.value)}>
                        {parentsFor(row).map((p) => <option key={p._id} value={p._id}>{pathOf(p)}</option>)}
                      </Select>
                    </FormControl>
                  )}
                  <FormControl>
                    <CustomFormLabel>Reason</CustomFormLabel>
                    <Textarea size="sm" rows={2} aria-label="Reason" value={form.reason || ""} onChange={(e) => set("reason", e.target.value)} />
                  </FormControl>
                </Box>
              );
            }
            return (
              <Box display="grid" gap={3}>
                <FormControl isRequired isInvalid={tried && !form.itemGroupName.trim()}>
                  <CustomFormLabel>Item Group Name</CustomFormLabel>
                  <Input size="sm" aria-label="Item Group Name" maxLength={140} value={form.itemGroupName} onChange={(e) => set("itemGroupName", e.target.value)} />
                </FormControl>
                {mode === "add" && row.root && (
                  <FormControl isRequired isInvalid={tried && !form.itemType}>
                    <CustomFormLabel>Item type</CustomFormLabel>
                    <Select size="sm" aria-label="Item type" value={form.itemType} onChange={(e) => set("itemType", e.target.value)}>
                      <option value="">Select</option>
                      {itemTypes.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </Select>
                  </FormControl>
                )}
                {mode === "edit" && parentOf(row) && <Text fontSize="xs" color="gray.600">Parent Item Group: {pathOf(parentOf(row))}</Text>}
                <Checkbox size="sm" isChecked={form.isGroup} onChange={(e) => set("isGroup", e.target.checked)}>Is Group (groups can go under it)</Checkbox>
                <FormControl>
                  <CustomFormLabel>GST HSN Code</CustomFormLabel>
                  <Select size="sm" aria-label="GST HSN Code" value={form.hsnCode} onChange={(e) => set("hsnCode", e.target.value)}>
                    <option value="">None (the group above's)</option>
                    {form.hsnCode && !hsnOptions.some((h) => h.hsnCode === form.hsnCode) && <option value={form.hsnCode}>{form.hsnCode}</option>}
                    {hsnOptions.map((h) => <option key={h.hsnCode} value={h.hsnCode}>{h.hsnCode}{h.gstRate !== null && h.gstRate !== undefined ? ` · GST ${h.gstRate}%` : ""}{h.description ? ` · ${h.description}` : ""}</option>)}
                  </Select>
                </FormControl>
                <TaxesGrid value={form.taxes} onChange={(v) => set("taxes", v)} helper="Its items (and the groups under it) with no taxes of their own take the row valid on the line's date, before their HSN code's" />
                {mode === "edit" && <DefaultsGrid rows={form.defaults} onChange={(v) => set("defaults", v)} choices={choices} choicesError={choicesError} />}
                {mode === "edit" && (
                  <FormControl>
                    <CustomFormLabel>Reason</CustomFormLabel>
                    <Input size="sm" aria-label="Reason" value={form.reason || ""} onChange={(e) => set("reason", e.target.value)} />
                  </FormControl>
                )}
              </Box>
            );
          }}
        </ErpDialog>
      )}
    </Box>
  );
}
