/** The Job Plan's words and colours (its list tabs and badges; the Job Sheet list's look) */
export const PLAN_TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "approved", "cancelled"] },
  draft: { label: "Draft", color: "#F6AD55", statuses: ["draft"] },
  approved: { label: "Approved", color: "#1BC5BD", statuses: ["approved"] },
  cancelled: { label: "Cancelled", color: "#6c757d", statuses: ["cancelled"] },
};
export const CALC_TABS = {
  complete: { label: "Complete", color: "#1BC5BD" },
  incomplete: { label: "Incomplete", color: "#F64E60" },
};
export const KIND_WORDS = { board: "Board", ink: "Ink", coating: "Coating", film: "Film", glue: "Glue" };
