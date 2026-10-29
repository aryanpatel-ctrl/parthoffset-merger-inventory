import { Box, Text } from "@chakra-ui/react";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";

/** Supplier picker (edit): suppliers set up for the PO's item types, else the master searched as the user types */
export default function PoSupplierSelect({ editor, value, onAddNew }) {
  const { suppliers, flags } = editor;
  const list = suppliers.list;
  const selected = value && !list.some((s) => String(s._id) === value) ? suppliers.byId(value) : null;
  return (
    <Box>
      <CustomSelect
        placeholder={!flags.hasItemsLoaded ? "Add the items first" : suppliers.loading ? "Loading suppliers…" : "Select supplier"}
        value={value}
        onChange={(e) => e.target.value && editor.change("supplier", e.target.value)}
        isDisabled={!flags.hasItemsLoaded}
        isSearchable
        onSearch={suppliers.search}
        isLoading={suppliers.loading}
        onAddNew={onAddNew}
        addNewLabel="Add new supplier"
      >
        {/* The selected supplier keeps its name even when it is not in this list / search page */}
        {value && !list.some((s) => String(s._id) === value) && <option value={value}>{selected?.supplierName || selected?.name || "Loading…"}</option>}
        {list.map((s) => <option key={s._id} value={String(s._id)}>{s.supplierName || s.name}</option>)}
      </CustomSelect>
      {suppliers.filtered && <Text fontSize="xs" color="fg.subtle" mt={1}>Suppliers set up for these item types</Text>}
    </Box>
  );
}
