import React, { useCallback } from "react";
import { saveFile } from "../../shared/doc/saveFile";
import { useCustomToast } from "../../hooks/useCustomToast";

/**
 * A report's Excel, saved signed in through the shared helper; a refusal is a toast with a title and the server's
 * reason (never a browser alert)
 *
 *   const downloadReport = useReportDownload();
 *   await downloadReport(`/report-foils/foils?${query}`, "FoilsReport.xlsx");
 */
export const useReportDownload = () => {
  const { showError } = useCustomToast();
  return useCallback(async (endpoint, fileName) => {
    try {
      await saveFile(endpoint, fileName);
    } catch (err) {
      showError("Report not downloaded", err?.message || "Something went wrong. Please try again.");
    }
  }, [showError]);
};

const isEmptyReactNode = (node) => {
  if (node === null || node === undefined || node === "") return true;
  if (typeof node === "string" && node.trim() === "") return true;
  if (typeof node === "number") return false;
  if (Array.isArray(node)) {
    return node.every(isEmptyReactNode);
  }
  if (React.isValidElement(node)) {
    const type = node.type;
    if (type) {
      if (typeof type === "string") {
        const lowerType = type.toLowerCase();
        if (["button", "img", "input", "select"].includes(lowerType)) {
          return false;
        }
        return isEmptyReactNode(node.props.children);
      } else {
        const componentName = type.name || type.displayName || "";
        const inspectableComponents = ["Text", "Box", "Flex", "HStack", "VStack", "Heading", "Center", "Grid", "GridItem"];
        if (inspectableComponents.includes(componentName)) {
          return isEmptyReactNode(node.props.children);
        }
        return false;
      }
    }
    return isEmptyReactNode(node.props.children);
  }
  return false;
};

export const wrapColumnsForReport = (columns) => {
  return columns.map((col) => {
    if (col.name === "Status") {
      return col;
    }

    const originalRender = col.render;
    const originalValue = col.value;

    if (typeof originalRender === "function") {
      return {
        ...col,
        render: (row) => {
          const val = originalRender(row);
          if (val === null || val === undefined || val === "") return "-";
          if (typeof val === "string" && (val.trim() === "" || val.trim() === "-")) return "-";
          if (isEmptyReactNode(val)) return "-";
          return val;
        }
      };
    }

    if (typeof originalValue === "function") {
      return {
        ...col,
        value: (row) => {
          const val = originalValue(row);
          if (val === null || val === undefined || val === "") return "-";
          if (typeof val === "string" && (val.trim() === "" || val.trim() === "-")) return "-";
          if (isEmptyReactNode(val)) return "-";
          return val;
        }
      };
    }

    return col;
  });
};
