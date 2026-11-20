/** What the Routings list, its View and its form share */
export const PATH = "/inventory/routings";
export const REQUIRED = "Required";
export const WHEN_ASKED = "When the SOB asks";
/** What a routing is for: its product (and category), its category, or the plant's standard one (no category) */
export const forOf = (r) => (r.standard ? "Standard routing" : r.productName ? `${r.productName} (${r.categoryName})` : r.categoryName);
