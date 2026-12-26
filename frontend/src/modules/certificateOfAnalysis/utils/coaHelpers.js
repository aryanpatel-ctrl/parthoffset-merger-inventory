import defaultLogo from "../../../assets/defualtLogo.png";

/**
 * Our company on the certificate (owner 2026-11-21: from its master and letterhead, never typed here): its letterhead
 * logo (the built-in one only when none is set), address and email
 */
export const coaLetterhead = (company) => ({
  logo: company?.logoUrl || defaultLogo,
  name: company?.legalName || company?.name || "",
  address: company?.address || "",
  email: company?.email || "",
});

export const formatDisplayDate = (dateValue) => {
  if (!dateValue) return "-";
  const d = new Date(dateValue);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

export const COA_SPEC_ROWS = [
  { key: "dimension", label: "Dimension" },
  { key: "paper", label: "Paper" },
  { key: "printingMethod", label: "Printing Method" },
  { key: "colour", label: "Colour" },
  { key: "pantone", label: "Pantone" },
  { key: "coating", label: "Coating" },
  { key: "lamination", label: "Lamination" },
  { key: "spotUv", label: "Spot UV" },
  { key: "foils", label: "Foils" },
  { key: "dieCut", label: "Die Cut" },
  { key: "dieCutEmboss", label: "Die Cut Emboss" },
  { key: "cutting", label: "Cutting" },
  { key: "folding", label: "Folding" },
  { key: "emboss", label: "Emboss" },
  { key: "pesting", label: "Pesting" },
  { key: "backToBackPesting", label: "Back to Back Pesting" },
  { key: "windowPesting", label: "Window Pesting" },
  { key: "binding", label: "Binding" },
];

/**
 * Returns true when a COA specification cell holds a meaningful value (not empty, "-", or "NO").
 */
export const hasCoaSpecValue = (value) => {
  const clean = String(value ?? "").trim().toLowerCase();
  return clean !== "" && clean !== "-" && clean !== "no";
};

/**
 * Splits COA product items into fixed-size pages (2 products per page).
 */
export const chunkCoaPages = (items, perPage = 2) => {
  const list = Array.isArray(items) ? items : [];
  const pages = [];
  for (let i = 0; i < list.length; i += perPage) {
    pages.push(list.slice(i, i + perPage));
  }
  return pages;
};

const joinUniqueCoaValues = (values) => {
  const seen = new Map();
  values.forEach((raw) => {
    const clean = String(raw ?? "").trim();
    if (!clean || clean === "-") return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) seen.set(key, clean);
  });
  return seen.size > 0 ? Array.from(seen.values()).join(", ") : "-";
};

/**
 * Builds shared page header values (Client, PO, PO Date, Invoice, Date) for 1-2 items on a COA page.
 */
export const buildCoaPageHeader = (pageItems) => {
  const items = Array.isArray(pageItems) ? pageItems : [];
  return {
    clientName: joinUniqueCoaValues(items.map((item) => item?.clientName)),
    poNo: joinUniqueCoaValues(items.map((item) => item?.poNo)),
    poDate: joinUniqueCoaValues(items.map((item) => formatDisplayDate(item?.poDate))),
    invoiceNo: joinUniqueCoaValues(items.map((item) => item?.invoiceNo)),
    date: joinUniqueCoaValues(items.map((item) => formatDisplayDate(item?.date))),
  };
};
