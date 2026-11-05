// Which inventory an item belongs to (its mark on the master) and which part of Stock Balance shows where stock stands
export const STOCK_SECTIONS = [
  { value: "store", label: "Store Inventory" },
  { value: "floor", label: "Floor Inventory" },
];

export const stockSectionLabel = (value) => STOCK_SECTIONS.find((s) => s.value === value)?.label || "Store Inventory";
