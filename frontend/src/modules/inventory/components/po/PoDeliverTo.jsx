/**
 * Where a PO's goods go: our store, or straight to a tooling vendor (owner 2026-12-26: the supplier takes our blank
 * plates to the plate vendor) and which stock of ours there they count as. Values: { deliverToVendor, deliverToKind }
 */
import { Box } from "@chakra-ui/react";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { useToolVendors, VENDOR_STOCK_KINDS } from "../../../../shared/vendorStock";

export default function PoDeliverTo({ vendor, kind, saved, onChange, isReadOnly = false }) {
  const vendors = useToolVendors(saved);
  return (
    <Box data-testid="po-deliver-to">
      <CustomSelect
        value={vendor || ""}
        aria-label="Deliver to"
        isSearchable
        isReadOnly={isReadOnly}
        onChange={(e) => onChange({ deliverToVendor: e.target.value || "", deliverToKind: e.target.value ? kind || VENDOR_STOCK_KINDS[0][0] : "" })}
      >
        <option value="">Our store</option>
        {vendors.map((v) => <option key={v._id} value={v._id}>{v.name}</option>)}
      </CustomSelect>
      {vendor && (
        <Box mt={1}>
          <CustomSelect value={kind || ""} aria-label="Counts there as" isReadOnly={isReadOnly} onChange={(e) => onChange({ deliverToVendor: vendor, deliverToKind: e.target.value })}>
            {VENDOR_STOCK_KINDS.map(([k, , label]) => <option key={k} value={k}>{label}</option>)}
          </CustomSelect>
        </Box>
      )}
    </Box>
  );
}
