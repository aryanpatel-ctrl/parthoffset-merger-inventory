import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Link as RouterLink, useParams } from "react-router-dom";
import { Box, Checkbox, Flex, FormControl, HStack, IconButton, Input, Link, SimpleGrid, Spinner, Stack, Text, Textarea, Wrap, WrapItem } from "@chakra-ui/react";
import { FiPlus, FiTrash2 } from "react-icons/fi";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../../shared/erp";
import ErpDialog from "../../../../shared/erp/ErpDialog";
import { CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import useItemMasterOptions from "../../hooks/useItemMasterOptions";
import { HsnSelect, ItemGroupSelect, PurchaseUnitSelect } from "../../components/ItemMasterFields";
import MasterHistory from "../../components/MasterHistory";
import useAttributeValues from "./useAttributeValues";

const PATH = "/inventory/item-templates";
const num = (v) => (v === null || v === undefined ? "" : String(Number(v)));
const rowValue = (r) => (r.value ?? (r.numericValue !== null && r.numericValue !== undefined ? num(r.numericValue) : null));

/** ERPNext's Create Variants: tick the sizes (the ones it has already ticked and fixed), or add new ones */
function CreateVariantsDialog({ isOpen, onClose, template, onMade }) {
  const { showSuccess, showError } = useCustomToast();
  const sizes = useAttributeValues("size");
  const has = new Set((template?.variantItems || []).map((v) => v.size).filter(Boolean));
  const [ticked, setTicked] = useState([]);
  const [added, setAdded] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (isOpen) { setTicked([]); setAdded([]); } }, [isOpen]);
  const okSide = (v) => Number(v) > 0 && Number(v) <= 200;
  const problems = [
    !ticked.length && !added.length && "Tick a size or add one",
    added.some((a) => !okSide(a.widthIn) || !okSide(a.lengthIn)) && "A new size is width and length in inches, each above 0 and up to 200",
  ].filter(Boolean);
  const save = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post(`${PATH}/${template._id}/variants`, { sizes: ticked, newSizes: added.map((a) => ({ widthIn: Number(a.widthIn), lengthIn: Number(a.lengthIn) })) });
      const made = res?.data?.made || [];
      const skipped = res?.data?.skipped || [];
      showSuccess("Variants made", `${made.length ? made.map((m) => m.name).join(", ") : "None made"}${skipped.length ? `. Already there: ${skipped.map((x) => x.size).join(", ")}` : ""}`);
      onMade();
      onClose();
    } catch (err) {
      showError("Not made", err.response?.data?.message || err.message || "Could not make the variants");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title="Create Variants" prompt={`One variant of ${template?.name ?? "the template"} per size ticked; a size it has already stays as it is.`}
      problems={problems} onSave={save} busy={busy} saveLabel="Create" size="xl" scroll testId="create-variants">
      <Stack spacing={4}>
        <Box>
          <Text fontSize="sm" fontWeight="semibold" mb={2}>Size</Text>
          <Wrap spacing={3} data-testid="variant-sizes">
            {sizes.map((s) => (
              <WrapItem key={s._id} minW="150px">
                <Checkbox size="sm" isChecked={has.has(s.attributeValue) || ticked.includes(s._id)} isDisabled={has.has(s.attributeValue)}
                  onChange={(e) => setTicked((t) => (e.target.checked ? [...t, s._id] : t.filter((x) => x !== s._id)))}>{s.attributeValue}</Checkbox>
              </WrapItem>
            ))}
          </Wrap>
        </Box>
        <Box>
          <Text fontSize="sm" fontWeight="semibold" mb={2}>New sizes (inches)</Text>
          {added.map((a, i) => (
            <HStack key={i} mb={2}>
              <Input size="sm" type="number" w="120px" aria-label={`Width ${i + 1}`} placeholder="Width in" value={a.widthIn} onChange={(e) => setAdded((l) => l.map((x, j) => (j === i ? { ...x, widthIn: e.target.value } : x)))} />
              <Text fontSize="sm">x</Text>
              <Input size="sm" type="number" w="120px" aria-label={`Length ${i + 1}`} placeholder="Length in" value={a.lengthIn} onChange={(e) => setAdded((l) => l.map((x, j) => (j === i ? { ...x, lengthIn: e.target.value } : x)))} />
              <IconButton size="sm" variant="ghost" aria-label={`Remove size ${i + 1}`} icon={<FiTrash2 />} onClick={() => setAdded((l) => l.filter((_, j) => j !== i))} />
            </HStack>
          ))}
          <Link as="button" type="button" fontSize="sm" color="fg.link" onClick={() => setAdded((l) => [...l, { widthIn: "", lengthIn: "" }])}><HStack spacing={1}><FiPlus /><Text as="span">Add size</Text></HStack></Link>
        </Box>
      </Stack>
    </ErpDialog>
  );
}

/** The template's own fields: its HSN, item group, unit bought in and description (its variants take the ones Item Variant Settings lists) */
function EditTemplateDialog({ isOpen, onClose, template, onSaved }) {
  const { showSuccess, showError } = useCustomToast();
  const [v, setV] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (isOpen && template) setV({ hsnCode: template.hsnCode || "", itemGroup: template.itemGroupId || "", purchaseUom: template.purchaseUom || "", description: template.description || "" });
  }, [isOpen, template]);
  const save = async () => {
    setBusy(true);
    try {
      await apiClient.put(`${PATH}/${template._id}`, { hsnCode: v.hsnCode || null, itemGroup: v.itemGroup || null, purchaseUom: v.purchaseUom || null, description: v.description || null });
      showSuccess("Template saved", `${template.name} saved; its variants take its listed fields`);
      onSaved();
      onClose();
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the template");
    } finally {
      setBusy(false);
    }
  };
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title={`Edit ${template?.name ?? "template"}`} prompt="Its variants take these fields when Item Variant Settings lists them." onSave={save} busy={busy} testId="edit-template">
      <SimpleGrid columns={1} spacing={3}>
        <HsnSelect value={v.hsnCode} onChange={(code) => setV((x) => ({ ...x, hsnCode: code }))} />
        <ItemGroupSelect itemType="paper" value={v.itemGroup} onChange={(id) => setV((x) => ({ ...x, itemGroup: id || "" }))} />
        <PurchaseUnitSelect stockUom={template?.stockUom} purchaseUnits={(template?.purchaseUoms || []).map((u) => u.uom)} value={v.purchaseUom} onChange={(u) => setV((x) => ({ ...x, purchaseUom: u || "" }))} />
        <FormControl>
          <CustomFormLabel>Description</CustomFormLabel>
          <Textarea size="sm" rows={2} aria-label="Description" value={v.description || ""} onChange={(e) => setV((x) => ({ ...x, description: e.target.value }))} />
        </FormControl>
      </SimpleGrid>
    </ErpDialog>
  );
}

/**
 * An item template (ERPNext: an Item with Has Variants; report 2026-12-01): a paper family. Its fields, its attribute rows
 * (a value fixes it for every variant; none: what the variants differ by), its variants with their stock, each opening its
 * paper; the Variants connection on the right; Create Variants (the sizes ticked) and Edit (its own fields)
 */
export default function ItemTemplateDoc() {
  const { id } = useParams();
  const { hasPermission } = usePermission();
  const { options: groups } = useItemMasterOptions("group", "paper");
  const [t, setT] = useState(null);
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const load = useCallback(() => {
    apiClient.get(`${PATH}/${id}`).then((res) => { setT(res.data); setError(null); }).catch((err) => setError(err.response?.data?.message || err.message || "Could not open the template"));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  if (error) return <Box p={5}><Text color="red.500" fontSize="sm">{error}</Text></Box>;
  if (!t) return <Box p={5}><Spinner size="sm" /></Box>;
  const words = t.attributes || {};
  const list = t.variantItems || [];
  const stock = list.reduce((s, v) => s + Number(v.stock || 0), 0);
  const group = groups.find((g) => g._id === t.itemGroupId);
  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${t.name} | Parthoffset`}</title></Helmet>
      <ErpPageHead
        title={t.name}
        subtitle={`${t.code} · Item Template · ${list.length} variant${list.length === 1 ? "" : "s"}`}
        indicator={<IndicatorPill label={t.status === 1 ? "Enabled" : "Disabled"} color={t.status === 1 ? "green" : "gray"} testId="template-status" />}
        primary={hasPermission("paper_create") && t.status === 1 ? { label: "Create Variants", onClick: () => setCreating(true) } : undefined}
        secondary={hasPermission("paper_update") ? [{ label: "Edit", onClick: () => setEditing(true) }] : []}
      />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}>
            <ErpHeadline color="blue" testId="template-headline">
              A template is never bought, stocked or put on a line: its variants are. {list.length ? `${list.length} size${list.length === 1 ? "" : "s"}, ${stock.toLocaleString("en-IN")} ${t.stockUom} in stock.` : "No variant yet: make its sizes with Create Variants."}
            </ErpHeadline>
          </ErpCard>
          <ErpCard testId="template-details">
            <ErpSection title="Item Template">
              <ErpFields columns={[
                [
                  { label: "Item Code", value: t.code },
                  { label: "Paper Quality", value: words.quality },
                  { label: "GSM", value: num(words.gsm) },
                  { label: "Paper Mill", value: words.mill || "None" },
                ],
                [
                  { label: "HSN Code", value: t.hsnCode },
                  { label: "Item Group", value: group?.label || group?.itemGroupName || null },
                  { label: "Default Unit of Measure", value: t.stockUom },
                  { label: "Purchase Unit", value: t.purchaseUom },
                  { label: "Description", value: t.description },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Item Variant Attributes">
              <ErpGrid testId="template-attributes" rows={t.attributeRows || []} rowKey={(r) => r.attributeId} columns={[
                { key: "attribute", label: "Attribute" },
                { key: "value", label: "Attribute Value", render: (r) => rowValue(r) ?? <Text as="span" color="fg.subtle">varies (each variant&apos;s own)</Text> },
              ]} />
            </ErpSection>
            <ErpSection title="Variants">
              <ErpGrid testId="template-variants" rows={list} empty="No variant yet" columns={[
                { key: "code", label: "Item Code", render: (v) => <Link as={RouterLink} to={`/admin/paper/update/${v._id}`} color="blue.600">{v.code}</Link> },
                { key: "name", label: "Item Name" },
                { key: "size", label: "Size", render: (v) => v.size || "-" },
                { key: "status", label: "Status", render: (v) => <IndicatorPill label={v.status === 1 ? "Enabled" : "Disabled"} color={v.status === 1 ? "green" : "gray"} /> },
                { key: "stock", label: "Stock", isNumeric: true, render: (v) => `${Number(v.stock || 0).toLocaleString("en-IN")} ${v.stockUom}` },
              ]} />
            </ErpSection>
            <ErpSection title="History" collapsible defaultOpen={false}>
              <MasterHistory history={t.history} words={{ hsnCode: "HSN Code", itemGroupId: "Item Group", purchaseUom: "Purchase Unit", description: "Description", status: "Status" }} />
            </ErpSection>
          </ErpCard>
        </Box>
        {/* Its connections, on the right (the ERPNext look): its variants */}
        <ErpSidebar side="right" testId="template-connections" groups={[
          { label: "Variants", count: list.length, empty: "None yet", items: list.slice(0, 12).map((v) => ({ key: v._id, label: v.size || v.code, sub: `${Number(v.stock || 0).toLocaleString("en-IN")} ${v.stockUom}`, to: `/admin/paper/update/${v._id}` })) },
          { label: "Item Templates", items: [{ key: "all", label: "All templates", to: "/admin/item-templates" }] },
        ]} />
      </Flex>
      <CreateVariantsDialog isOpen={creating} onClose={() => setCreating(false)} template={t} onMade={load} />
      <EditTemplateDialog isOpen={editing} onClose={() => setEditing(false)} template={t} onSaved={load} />
    </Box>
  );
}
