/**
 * ERPNext 16's desk, measured from a live Material Request form (frappe-bench, parthoffset.localhost, 2026-11-16):
 * the values its CSS gives (Inter 14px; text #383838, labels #525252, light #7c7c7c; controls #f3f3f3, 28px, 8px
 * corners; lines #ededed; grids 10px corners on #f8f8f8; the primary button #171717). Used by the ERPNext look
 */
export const ERP = {
  font: '"InterVariable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  heading: "#171717",
  // The owner's text colour (2026-11-16: #4A5568 in place of ERPNext's #383838)
  text: "#4A5568",
  label: "#525252",
  light: "#7c7c7c",
  faint: "#999999",
  control: "#f3f3f3",
  subtle: "#f8f8f8",
  border: "#ededed",
  border2: "#e2e2e2",
  primary: "#171717",
  primaryHover: "#4A5568",
  radius: "8px",
  radiusMd: "10px",
  size: "14px",
  sizeSm: "13px",
  headH: "48px",
  sidebarW: "278px",
};

/** ERPNext's buttons: default grey, primary near-black, both 8px corners, 14px, 4px 8px padding (28px high) */
/**
 * The app's own text colour inside a page, set to the owner's (#4A5568): the theme's fg.default and gray.800 are
 * #383838 everywhere else; these CSS variables change them for one page only (sx on the page's root)
 */
export const TEXT_TONE = { "--chakra-colors-fg-default": ERP.text, "--chakra-colors-gray-800": ERP.text };

export const erpButton = (kind = "default") => ({
  h: "28px",
  minW: "auto",
  px: "8px",
  fontSize: ERP.size,
  fontWeight: 420,
  borderRadius: ERP.radius,
  bg: kind === "primary" ? ERP.primary : kind === "danger" ? "#cc2929" : ERP.control,
  color: kind === "default" ? ERP.text : "white",
  border: "none",
  boxShadow: "none",
  _hover: { bg: kind === "primary" ? ERP.primaryHover : kind === "danger" ? "#b52a2a" : ERP.border2 },
  _active: { bg: kind === "primary" ? ERP.primaryHover : ERP.border2 },
  _disabled: { opacity: 0.5, cursor: "not-allowed" },
});
