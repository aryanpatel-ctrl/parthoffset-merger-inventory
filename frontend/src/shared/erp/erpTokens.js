/**
 * The document pages' look. First measured from ERPNext 16's desk (2026-11-16); owner 2026-12-21: every inventory and
 * manufacturing screen looks like our Sales Order Booking / Art Work / Job Sheet screens: Poppins, labels 11px #4C585B,
 * section heads bold #4C585B, values black on the grey #f3f3f3 control, table heads on the lists' light blue
 */
export const ERP = {
  font: "'Poppins', Helvetica, sans-serif",
  heading: "#1E1E1E",
  text: "#1E1E1E",
  label: "#4C585B",
  light: "#7c7c7c",
  faint: "#999999",
  control: "#f3f3f3",
  subtle: "#f8f8f8",
  border: "#ededed",
  border2: "#e2e2e2",
  // A table's head, as the lists and the SOB form's history table
  tableHead: "rgb(231, 240, 255)",
  // The main button: the app's own blue (owner 2026-11-16: back to the button the pages had), white text, darker on hover
  primary: "#275B9B",
  primaryHover: "#214e85",
  primaryText: "white",
  radius: "8px",
  radiusMd: "10px",
  size: "13px",
  sizeSm: "12px",
  headH: "48px",
  sidebarW: "278px",
};

/** ERPNext's buttons: default grey, primary near-black, both 8px corners, 14px, 4px 8px padding (28px high) */
export const erpButton = (kind = "default") => ({
  h: "28px",
  minW: "auto",
  px: "8px",
  fontSize: ERP.size,
  fontWeight: 500,
  borderRadius: ERP.radius,
  bg: kind === "primary" ? ERP.primary : kind === "danger" ? "#cc2929" : ERP.control,
  color: kind === "default" ? ERP.text : kind === "primary" ? ERP.primaryText : "white",
  border: "none",
  boxShadow: "none",
  _hover: { bg: kind === "primary" ? ERP.primaryHover : kind === "danger" ? "#b52a2a" : ERP.border2 },
  _active: { bg: kind === "primary" ? ERP.primaryHover : ERP.border2 },
  _disabled: { opacity: 0.5, cursor: "not-allowed" },
});
