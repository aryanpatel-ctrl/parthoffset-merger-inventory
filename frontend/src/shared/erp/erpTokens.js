/**
 * ERPNext 16's desk, measured from a live Material Request form (frappe-bench, parthoffset.localhost, 2026-11-16):
 * the values its CSS gives (Inter 14px; text #383838, labels #525252, light #7c7c7c; controls #f3f3f3, 28px, 8px
 * corners; lines #ededed; grids 10px corners on #f8f8f8; the primary button #171717). Used by the ERPNext look
 */
export const ERP = {
  font: '"InterVariable", "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  heading: "#171717",
  text: "#383838",
  label: "#525252",
  light: "#7c7c7c",
  faint: "#999999",
  control: "#f3f3f3",
  subtle: "#f8f8f8",
  border: "#ededed",
  border2: "#e2e2e2",
  // The main button: the app's own blue (owner 2026-11-16: back to the button the pages had), white text, darker on hover
  primary: "#275B9B",
  primaryHover: "#214e85",
  primaryText: "white",
  radius: "8px",
  radiusMd: "10px",
  size: "14px",
  sizeSm: "13px",
  headH: "48px",
  sidebarW: "278px",
};

/** ERPNext's buttons: default grey, primary near-black, both 8px corners, 14px, 4px 8px padding (28px high) */
export const erpButton = (kind = "default") => ({
  h: "28px",
  minW: "auto",
  px: "8px",
  fontSize: ERP.size,
  fontWeight: 420,
  borderRadius: ERP.radius,
  bg: kind === "primary" ? ERP.primary : kind === "danger" ? "#cc2929" : ERP.control,
  color: kind === "default" ? ERP.text : kind === "primary" ? ERP.primaryText : "white",
  border: "none",
  boxShadow: "none",
  _hover: { bg: kind === "primary" ? ERP.primaryHover : kind === "danger" ? "#b52a2a" : ERP.border2 },
  _active: { bg: kind === "primary" ? ERP.primaryHover : ERP.border2 },
  _disabled: { opacity: 0.5, cursor: "not-allowed" },
});
