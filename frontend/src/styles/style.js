
export const lightTheme = {
  bg1: "black",
  bg2: "#FFFFFF",
  bg3: "#F8FAFC",
  bg4: "#EFF3F6",
  text: "white",

  textColor1: "black",
  textColor2: "#4C585B",
  textColor3: "black",
  textColor4: "#4C585B",

  activeColor1: "#1A5E14",
  activeColor2: "#1dde0d",
  activeColor3: "#319795",
  activeColor4: "#FCDB9F",

  button1: {
    size: "xs",
    borderRadius: "md",
    bgColor: "#275B9B",
    _hover: { bgColor: "transparent", color: "#275B9B", border: "1px solid #275B9B" },
    color: "white",
  },

  button2: {
    borderRadius: 0,
    bgColor: "#BA922F",
    color: "black",
    _hover: { bgColor: "" },
    size: "sm",
  },

  button3: {
    borderRadius: "md",
    background: "#3F4254",
    color: "white",
    size: "xs",
    variant: "outline",
    _hover: {
      color: "#3F4254",
      background: "transparent",
      border: "1px solid #3F4254",
    },
  },

  iconButton1: {
    size: "sm",
    bgColor: "transparent",
    color: "#009B17",
    _hover: { bgColor: "" },
  },

  iconButton2: {
    bgColor: "#BA922F",
    color: "black",
    _hover: { bgColor: "" },
    size: "xs",
  },

  iconButton3: {
    color: "#2D68A5",
    size: "sm",
    variant: "outline",
    border: "0",
  },

  input1: {
    size: "xs",
    color: "black",
    borderRadius: "md",
    // borderColor: "#D1D1D1",
    focusBorderColor: "#275B9B",
  },

  heading: {
    color: "#1E1E1E",
    as: "h6",
    size: "xs",
    textAlign: "left",
  },

  select: {
    size: "xs",
    borderRadius: "md",
    focusBorderColor: "#275B9B",
    options: {
 textAlign: "left"
    },
  },

  multiSelect: {
    size: "sm",
    bg: "transparent",
    _hover: { bgColor: "" },
    _active: { border: "1px solid black" },
    textAlign: "left",
  },

  sidebar: {
    items: {
      iconOnly: {
        width: "100%",
        color: "#4C585B",
      },
      expanded: {
        // color: "white",
        // _active: { bgColor: "white", color: "#FF0000" },
        _hover: { bgColor: "#275B9B", color: "white" },
        color: "#4C585B",
        // borderBottom: "1px solid #D1D1D1",
        // paddingBottom: "7px",
        width: "100%",
        // borderRadius: "5px",
        fontWeight: 400,
        alignItems: "center",
        text: {
          className: "nav-link",
          fontSize: "sm",
          whiteSpace: "nowrap",
          // _hover: {color: "red"}
        },
      },
    },

    subItems: {
      iconOnly: {},
      expanded: {},
    },
  },

  sidebarToggler: {
    size: "sm",
    display: { base: "none", md: "flex" },
    bgColor: "white",
    p: 1,
    fontSize: "25px",
    color: "#727272",
  },

  breadcumb: {
    title: {
      color: "#3F4254",
      fontSize: { base: "15px", md: "14px" },
      fontWeight: "700",
    },
    cumbs: {
      color: "#4C585B",
      px: 1,
      display: { base: "none", md: "flex" },
      fontSize: { base: "10px", md: "10px", xl: "12px" },
    },
  },

  mainBox: {
    overflow: "hidden",
    mb: 2,
    // ml: { base: 0, md: 0 },
    bgColor: "white",
    // boxShadow: "0 4px 6px rgba(0, 0, 0, 0.1), 0 1px 3px rgba(0, 0, 0, 0.08)",
    borderRadius: "10px",
  },

  table: {
    fontSize: "11px",
    fontWeight: 400,
    // variant: "striped",
    // colorScheme: "whiteAlpha",
    color: "#ECF4FF",
    size: "sm",

    // Light blue head (user's choice 2026-10-23, the theme's bg.tableHeader; was grey #f3f3f3)
    th: {
      bgColor: "bg.tableHeader",
      color: "#525252",
      fontSize: "12px",
      height: "28px",
      // Bold + first letter of each word capital (TEAM, "Header Font Bold"); OURS had 500 / none (sentence case)
      fontWeight: "600",
      textTransform: "capitalize",
      letterSpacing: "normal",
      whiteSpace: "nowrap",
      textAlign: "center",
      // border: "1px solid #D0D0D0",
    },

    td: {
      color: "#383838",
      textAlign: "center",
      fontSize: "12px",
      // border: "1px solid #D0D0D0",
    },
  },

  form: {
    label: {
      fontSize: "11px",
      color: "#4C585B",
      noOfLines: 1,
      mb: 0.5,
    },

    helperText: {
      fontSize: "12px",
      color: "#585858",
    },

    errorText: {
      fontSize: "12px",
      color: "#FF0000",
    },
  },

  stepper: {
    size: { base: "md", md: "md" },
    position: "sticky",
    top: -3,
    bg: "#EBEBEB",
    colorScheme: "red",
    zIndex: 1,
    color: "black",
    p: 2,
    borderRadius: "md",
    stepSeparator: {
      bgColor: "#4C585B",
    },
    stepIndicator: {
      borderColor: "#4C585B",
    },
  },
};
