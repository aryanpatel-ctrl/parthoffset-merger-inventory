import { Box, Button, FormControl, FormErrorMessage, FormHelperText, Input, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { CustomFormLabel, CustomSelect } from "../../../shared/components/forms";
import useItemMasterOptions from "../hooks/useItemMasterOptions";

const small = { height: "1.5rem", fontSize: "0.75rem" };

/**
 * The item forms' boxes of the item master's own masters (report 2026-12-01), in the old forms' look:
 *   ItemGroupSelect     Master › Item Group of the item's type (none chosen: the type's group)
 *   HsnSelect           Master › GST HSN Code (each with its GST %); the item's own code stays listed
 *   TaxesGrid           the item's taxes rows (Item Tax Template from a date)
 *   PurchaseUnitSelect  the unit the item is bought in: its stock unit or one of its purchase units (none: as before)
 *   ItemGroupFilter     a list's filter by item group (its whole branch)
 */
export function ItemGroupSelect({ itemType, value, onChange, isReadOnly, error }) {
  const { options } = useItemMasterOptions("group", itemType);
  const listed = value && !options.some((o) => o._id === value) ? [{ _id: value, label: "Its group (inactive)" }, ...options] : options;
  return (
    <FormControl isInvalid={!!error} data-testid="item-group">
      <CustomFormLabel>Item Group</CustomFormLabel>
      <CustomSelect placeholder="Its type's own group" aria-label="Item Group" value={value || ""} isReadOnly={isReadOnly} onChange={(e) => onChange(e.target.value || null, listed.find((o) => o._id === e.target.value))} style={small}>
        {listed.map((o) => <option key={o._id} value={o._id}>{o.label}</option>)}
      </CustomSelect>
      {error && <FormErrorMessage>{error}</FormErrorMessage>}
    </FormControl>
  );
}

export function HsnSelect({ value, onChange, isReadOnly, error, helper }) {
  const { options } = useItemMasterOptions("hsn");
  const listed = value && !options.some((o) => o.hsnCode === value) ? [{ hsnCode: value, description: null, gstRate: null }, ...options] : options;
  return (
    <FormControl isInvalid={!!error} data-testid="hsn-code">
      <CustomFormLabel>GST HSN Code</CustomFormLabel>
      <CustomSelect placeholder="Select HSN Code" aria-label="HSN Code" value={value || ""} isReadOnly={isReadOnly} onChange={(e) => onChange(e.target.value || "")} style={small}>
        {listed.map((o) => (
          <option key={o.hsnCode} value={o.hsnCode}>
            {o.hsnCode}{o.gstRate !== null && o.gstRate !== undefined ? ` · GST ${o.gstRate}%` : ""}{o.description ? ` · ${o.description}` : ""}
          </option>
        ))}
      </CustomSelect>
      {error ? <FormErrorMessage>{error}</FormErrorMessage> : helper ? <FormHelperText fontSize="xs">{helper}</FormHelperText> : null}
    </FormControl>
  );
}

export function PurchaseUnitSelect({ stockUom, purchaseUnits = [], value, onChange, isReadOnly, error }) {
  const units = [...new Set([stockUom, ...purchaseUnits, ...(value ? [value] : [])].filter(Boolean))];
  return (
    <FormControl isInvalid={!!error} data-testid="purchase-uom">
      <CustomFormLabel>Bought In (Purchase Unit)</CustomFormLabel>
      <CustomSelect placeholder="Not set" aria-label="Bought In" value={value || ""} isReadOnly={isReadOnly} onChange={(e) => onChange(e.target.value || null)} style={small}>
        {units.map((u) => <option key={u} value={u}>{u}</option>)}
      </CustomSelect>
      {error ? <FormErrorMessage>{error}</FormErrorMessage> : <FormHelperText fontSize="xs">RFQ, PO and MR lines start in this unit</FormHelperText>}
    </FormControl>
  );
}

/**
 * ERPNext's "Taxes" child table (an item's, an item group's or a GST HSN Code's): each row an Item Tax Template and the
 * date it is valid from (empty: always). `value` the rows as the form keeps them: [{ itemTaxTemplate, validFrom }]; the
 * answers' rows ({ itemTaxTemplateId, validFrom }) are read by taxesFrom
 */
export const taxesFrom = (rows) => (rows || []).map((t) => ({ itemTaxTemplate: t.itemTaxTemplateId || t.itemTaxTemplate || "", validFrom: t.validFrom ? String(t.validFrom).slice(0, 10) : "" }));
/** The rows the API takes: chosen templates only; an empty date none */
export const taxesBody = (rows) => (rows || []).filter((t) => t.itemTaxTemplate).map((t) => ({ itemTaxTemplate: t.itemTaxTemplate, validFrom: t.validFrom || null }));

export function TaxesGrid({ value = [], onChange, isReadOnly, label = "Taxes", helper = "The GST a purchase line takes: the row valid on its date (none: the item group's, the HSN code's, then the default)" }) {
  const { options } = useItemMasterOptions("taxTemplates");
  const rows = value || [];
  const set = (i, key, v) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: v } : r)));
  return (
    <Box data-testid="taxes-grid">
      <CustomFormLabel>{label}</CustomFormLabel>
      <Table size="sm" variant="simple" borderWidth="1px" borderColor="gray.200">
        <Thead bg="gray.50">
          <Tr>
            <Th w="40px" fontSize="0.7rem">No.</Th>
            <Th fontSize="0.7rem">Item Tax Template</Th>
            <Th fontSize="0.7rem">Valid From</Th>
            {!isReadOnly && <Th w="70px" />}
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && <Tr><Td colSpan={4} fontSize="xs" color="gray.500">No rows</Td></Tr>}
          {rows.map((r, i) => {
            const listed = r.itemTaxTemplate && !options.some((o) => o._id === r.itemTaxTemplate) ? [{ _id: r.itemTaxTemplate, title: r.title || "Its template (disabled)" }, ...options] : options;
            return (
              <Tr key={i}>
                <Td fontSize="xs">{i + 1}</Td>
                <Td>
                  <Select size="xs" aria-label={`Item Tax Template ${i + 1}`} value={r.itemTaxTemplate || ""} isDisabled={isReadOnly} onChange={(e) => set(i, "itemTaxTemplate", e.target.value)}>
                    <option value="">Select template</option>
                    {listed.map((o) => <option key={o._id} value={o._id}>{o.title}</option>)}
                  </Select>
                </Td>
                <Td><Input size="xs" type="date" aria-label={`Valid From ${i + 1}`} value={r.validFrom || ""} isDisabled={isReadOnly} onChange={(e) => set(i, "validFrom", e.target.value)} /></Td>
                {!isReadOnly && <Td><Button size="xs" variant="ghost" colorScheme="red" onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</Button></Td>}
              </Tr>
            );
          })}
        </Tbody>
      </Table>
      {!isReadOnly && <Button mt={1} size="xs" variant="outline" onClick={() => onChange([...rows, { itemTaxTemplate: "", validFrom: "" }])}>Add Row</Button>}
      {helper && <Text fontSize="xs" color="gray.600" mt={1}>{helper}</Text>}
    </Box>
  );
}

export function ItemGroupFilter({ itemType, itemTypes, value, onChange, w = "200px" }) {
  const { options: all } = useItemMasterOptions("group", itemType);
  const options = itemTypes ? all.filter((o) => itemTypes.includes(o.itemType)) : all;
  return (
    <Select size="sm" w={w} bg="white" aria-label="Item Group" value={value || ""} onChange={(e) => onChange(e.target.value)} data-testid="item-group-filter">
      <option value="">All item groups</option>
      {options.map((o) => <option key={o._id} value={o._id}>{o.label}</option>)}
    </Select>
  );
}
