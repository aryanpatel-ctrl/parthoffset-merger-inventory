import { extendTheme } from "@chakra-ui/react";
// Self-hosted Poppins in every weight the UI uses (the bare package import is 400 only, so
// 500/600/700 text was synthesised by the browser)
import "@fontsource/poppins/400.css";
import "@fontsource/poppins/500.css";
import "@fontsource/poppins/600.css";
import "@fontsource/poppins/700.css";

/**
 * App theme: the ERPNext-style UI standard (frontend/docs/ui-standard.md §7: the status colours), with our brand kept (decision D2/D3,
 * 2026-10-16): Poppins and the blue #275B9B for primary buttons. Everything else follows the standard:
 * neutral greys, semantic colour tokens, sentence case (no uppercase badges / table heads / tabs), one
 * status pill colour set (indicator.*) and the notice-line colours (notice.*).
 *
 * Kept on purpose so existing pages keep working: Button's default variant stays Chakra's "solid" (so
 * colorScheme="red" etc. still colours a button) and the "ghost" / "outline" variants are Chakra's. The new
 * variants are opt-in: variant="primary" (brand blue), "secondary" (grey), "danger".
 */

const FONT = `'Poppins', Helvetica, sans-serif`;

// Brand blue (primary buttons, links in the document head)
const brand = {
  50: "#eef3f9", 100: "#d5e1ef", 200: "#adc3df", 300: "#7f9fc9", 400: "#4f78b1",
  500: "#275B9B", 600: "#214e85", 700: "#1b416e", 800: "#153357", 900: "#0f2540",
};

// Frappe espresso neutral scale (replaces Chakra's blue-tinted gray)
const gray = {
  50: "#f8f8f8", 100: "#f3f3f3", 200: "#ededed", 300: "#e2e2e2", 400: "#c7c7c7",
  500: "#999999", 600: "#7c7c7c", 700: "#525252", 800: "#383838", 900: "#171717",
};

// Status pills: bg = <c>-100, fg = text-on-<c>
const indicator = {
  gray: { bg: "#f3f3f3", fg: "#525252" },
  orange: { bg: "#fff1e7", fg: "#bd3e0c" },
  yellow: { bg: "#fff7d3", fg: "#ab6e05" },
  blue: { bg: "#edf6fd", fg: "#0070cc" },
  green: { bg: "#e4f5e9", fg: "#16794c" },
  red: { bg: "#fff0f0", fg: "#b52a2a" },
  purple: { bg: "#f9f0ff", fg: "#6e399d" },
  cyan: { bg: "#e0f8ff", fg: "#267a94" },
};

// Notice line under a document's head: bg = <c>-100, fg = <c>-800
const notice = {
  blue: { bg: "#edf6fd", fg: "#005ca3" },
  green: { bg: "#e4f5e9", fg: "#16794c" },
  yellow: { bg: "#fff7d3", fg: "#8c5600" },
  orange: { bg: "#fff1e7", fg: "#9e3513" },
  red: { bg: "#fff0f0", fg: "#941f1f" },
  // Cancelled or done with: nothing more to do
  gray: { bg: "#f3f4f6", fg: "#4b5563" },
};

// Inputs: filled grey, no visible border until focus
const filledField = {
  bg: "bg.muted",
  border: "1px solid",
  borderColor: "transparent",
  borderRadius: "md",
  color: "fg.default",
  _placeholder: { color: "fg.placeholder" },
  _hover: { bg: "gray.200" },
  _focusVisible: { bg: "white", borderColor: "brand.500", boxShadow: "0 0 0 1px #275B9B" },
  _invalid: { borderColor: "red.400", boxShadow: "none" },
  _disabled: { opacity: 1, bg: "gray.50", color: "fg.subtle", cursor: "not-allowed" },
};
const fieldSizeSm = { h: "28px", px: 2, fontSize: "sm", borderRadius: "md" };

const theme = extendTheme({
  fonts: { heading: FONT, body: FONT },
  fontSizes: { "2xs": "11px", xs: "12px", sm: "13px", md: "14px", lg: "16px", xl: "18px", "2xl": "20px", "3xl": "24px" },
  fontWeights: { normal: 400, medium: 500, semibold: 600, bold: 600 },
  radii: { none: "0", sm: "4px", base: "6px", md: "8px", lg: "10px", xl: "12px", full: "9999px" },
  shadows: {
    xs: "rgba(0,0,0,0.05) 0px 0.5px 0px 0px, rgba(0,0,0,0.08) 0px 0px 0px 1px, rgba(0,0,0,0.05) 0px 2px 4px 0px",
    sm: "0px 1px 2px rgba(0,0,0,0.1)",
    md: "0px 0px 1px rgba(0,0,0,0.12), 0px 0.5px 2px rgba(0,0,0,0.15), 0px 2px 3px rgba(0,0,0,0.16)",
    lg: "0px 0px 1px rgba(0,0,0,0.35), 0px 6px 8px -4px rgba(0,0,0,0.1)",
    outline: "0px 0px 0px 2px #c9c9c9",
  },
  colors: { gray, brand, indicator, notice },
  semanticTokens: {
    colors: {
      "fg.heading": "gray.900",
      "fg.default": "gray.800",
      "fg.muted": "gray.700",
      "fg.subtle": "gray.600",
      "fg.placeholder": "gray.500",
      "border.default": "gray.200",
      "border.strong": "gray.300",
      // A control's outline (search, filters, the status toggle): the current app's dark slate, in one place
      "border.control": "#4C585B",
      "bg.page": "white",
      "bg.subtle": "gray.50",
      "bg.muted": "gray.100",
      // Table headers (lists, item grids, every table): light blue, user's choice 2026-10-23 (was grey)
      "bg.tableHeader": "rgb(231, 240, 255)",
    },
  },
  styles: {
    global: {
      body: { bg: "bg.page", color: "fg.default", fontSize: "sm", lineHeight: 1.5 },
      "*, *::before, *::after": { borderColor: "border.default" },
      // The team's rules (their screens): table headers bold and capitalised, badges capitalised,
      // menus without the blurred text of an animated layer. Kept in this one `styles` block: a second `styles` or
      // `components` key in this object would replace the first whole (it did after the merge: no blue buttons)
      "th, .chakra-table th": { textTransform: "capitalize !important", fontWeight: "600 !important" },
      ".chakra-badge": { textTransform: "capitalize !important" },
      // Dropdown options and tags hold data (a client's, a product's name): shown as typed (owner 2026-11-09)
      ".chakra-menu__menu-list, [role='menu']": {
        willChange: "auto !important",
        WebkitFontSmoothing: "subpixel-antialiased !important",
        fontSmoothing: "subpixel-antialiased !important",
      },
      ".chakra-menu__menuitem, [role='menuitem']": {
        transition: "none !important",
        WebkitFontSmoothing: "subpixel-antialiased !important",
        fontSmoothing: "subpixel-antialiased !important",
      },
    },
  },
  components: {
    Badge: {
      // Chakra default is uppercase + bold: sentence case only
      baseStyle: { textTransform: "none", fontWeight: "normal", fontSize: "xs", borderRadius: "full", px: 2, lineHeight: "20px" },
    },
    Table: {
      baseStyle: {
        th: { textTransform: "none", letterSpacing: "normal", fontFamily: "body", fontWeight: "normal" },
      },
      sizes: {
        sm: {
          th: { px: 2, py: 0, h: "32px", fontSize: "xs" },
          td: { px: 2, py: "6px", fontSize: "sm" },
        },
      },
      variants: {
        simple: {
          th: { color: "fg.subtle", bg: "bg.tableHeader", borderColor: "border.default" },
          td: { color: "fg.muted", borderColor: "border.default" },
        },
      },
      defaultProps: { size: "sm", variant: "simple" },
    },
    Tabs: {
      // No fill, 1px underline on the active tab
      variants: {
        line: {
          tablist: { borderBottom: "1px solid", borderColor: "border.default", gap: 6 },
          tab: {
            px: 0, py: "10px", fontSize: "sm", fontWeight: "normal", textTransform: "none",
            color: "fg.subtle", borderBottom: "1px solid", borderColor: "transparent", mb: "-1px",
            _selected: { color: "fg.heading", borderColor: "gray.800" },
            _active: { bg: "transparent" },
          },
        },
      },
      defaultProps: { variant: "line", size: "sm" },
    },
    Button: {
      baseStyle: { fontWeight: "medium", borderRadius: "md", textTransform: "none" },
      sizes: {
        sm: { h: "28px", minW: "28px", px: 2, fontSize: "sm" },
        xs: { h: "24px", minW: "24px", px: 2, fontSize: "xs" },
      },
      variants: {
        // Brand blue (D3): the one primary-styled control of a page head
        primary: {
          bg: "brand.500", color: "white",
          _hover: { bg: "brand.600", _disabled: { bg: "brand.500" } },
          _active: { bg: "brand.700" },
        },
        secondary: {
          bg: "bg.muted", color: "fg.default",
          _hover: { bg: "gray.300", _disabled: { bg: "bg.muted" } },
          _active: { bg: "gray.300" },
        },
        danger: { bg: "#e03636", color: "white", _hover: { bg: "#cc2929", _disabled: { bg: "#e03636" } } },
      },
      defaultProps: { size: "sm" },
    },
    Input: {
      variants: { filled: { field: filledField, addon: { bg: "bg.muted", border: "none" } } },
      sizes: { sm: { field: fieldSizeSm, addon: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    NumberInput: {
      variants: { filled: { field: filledField } },
      sizes: { sm: { field: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    Select: {
      variants: { filled: { field: filledField } },
      sizes: { sm: { field: fieldSizeSm } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    Textarea: {
      variants: { filled: filledField },
      sizes: { sm: { px: 2, py: "6px", fontSize: "sm", borderRadius: "md" } },
      defaultProps: { variant: "filled", size: "sm" },
    },
    FormLabel: {
      // The SOB / Art Work / Job Sheet label (owner 2026-12-21: every screen alike): 11px #4C585B, just above its field
      baseStyle: { fontSize: "11px", fontWeight: "normal", color: "#4C585B", mb: "2px", marginEnd: 0 },
    },
    // " *" after required labels
    Form: { baseStyle: { requiredIndicator: { color: "#eb9091", ml: 1 }, helperText: { fontSize: "xs", color: "fg.subtle", mt: 1 } } },
    FormError: { baseStyle: { text: { fontSize: "xs", color: "#cc2929", mt: 1 }, icon: { display: "none" } } },
    Menu: {
      baseStyle: {
        list: { minW: "200px", py: 1, borderRadius: "md", border: "1px solid", borderColor: "border.default", boxShadow: "md", fontSize: "sm" },
        item: { px: 3, py: "6px", _hover: { bg: "bg.muted" }, _focus: { bg: "bg.muted" } },
        groupTitle: { mx: 3, my: 1, fontSize: "xs", fontWeight: "normal", color: "fg.subtle", textTransform: "none" },
        command: { fontSize: "xs", color: "fg.subtle" },
        divider: { my: 1, borderColor: "border.default" },
      },
    },
    Modal: {
      baseStyle: {
        dialog: { borderRadius: "xl", boxShadow: "md" },
        header: { fontSize: "lg", fontWeight: "medium", color: "fg.heading", pb: 2 },
        footer: { gap: 2 },
      },
    },
    Tooltip: { baseStyle: { fontSize: "xs", bg: "gray.800", color: "white", borderRadius: "sm", px: 2, py: 1 } },
    Heading: { baseStyle: { fontWeight: "medium", color: "fg.heading" } },
    Divider: { baseStyle: { borderColor: "border.default", opacity: 1 } },
  },
});

export default theme;
