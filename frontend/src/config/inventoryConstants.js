/**
 * The item types the inventory forms show until the server's lists arrive (useInventoryEnums; GET
 * /inventory/settings/enums is the one source). Payment terms, modes of transport and GST slabs are never typed here:
 * they are the server's (Master › Reasons, core/tax/gst-rates), BUYING-07
 */
export const ITEM_TYPES = [
  { value: "paper", label: "Paper" },
  { value: "ink", label: "Ink & Chemicals" },
  { value: "films", label: "Films" },
  { value: "packing", label: "Packing Material" },
  { value: "other", label: "Other" },
];

