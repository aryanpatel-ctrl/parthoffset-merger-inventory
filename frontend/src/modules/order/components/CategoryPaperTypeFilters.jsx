import { useMemo } from "react";
import { Select } from "@chakra-ui/react";
import { useMasterData } from "../../../Admin/context/MasterDataContext";

const byName = (a, b) => (a.name || "").localeCompare(b.name || "");
const idOf = (v) => (v && typeof v === "object" ? String(v._id || v.id || v) : String(v));

/**
 * The Category and Paper Type filters of the order lists (Order Received, Sales Order Booking): the app's master data
 * (no fetch of its own). A new category clears the paper type; the paper types offered are the category's own.
 *
 *   <CategoryPaperTypeFilters categoryId={c} paperTypeId={p} onChange={({ categoryId, paperTypeId }) => …} />
 */
export default function CategoryPaperTypeFilters({ categoryId, paperTypeId, onChange }) {
  const masterData = useMasterData();
  const categories = useMemo(() => [...(masterData.data.categories || [])].sort(byName), [masterData.data.categories]);
  const paperTypes = useMemo(() => [...(masterData.data.paperTypes || [])].sort(byName), [masterData.data.paperTypes]);
  const offered = useMemo(() => {
    const cat = categoryId ? categories.find((c) => c._id === categoryId) : null;
    const allowed = (cat?.allowedPaperTypes || []).map(idOf);
    return allowed.length ? paperTypes.filter((p) => allowed.includes(String(p._id))) : paperTypes;
  }, [categories, paperTypes, categoryId]);

  const look = { size: "xs", fontSize: "xs", w: { base: "120px", lg: "150px" }, bg: "white", borderRadius: "md", borderColor: "#4C585B" };
  return (
    <>
      <Select
        {...look}
        placeholder="All Categories"
        aria-label="Category"
        value={categoryId}
        onChange={(e) => onChange({ categoryId: e.target.value, paperTypeId: "" })}
      >
        {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
      </Select>
      <Select
        {...look}
        placeholder="All Paper Types"
        aria-label="Paper type"
        value={paperTypeId}
        onChange={(e) => onChange({ categoryId, paperTypeId: e.target.value })}
        isDisabled={!categoryId && paperTypes.length > 0}
      >
        {offered.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
      </Select>
    </>
  );
}
