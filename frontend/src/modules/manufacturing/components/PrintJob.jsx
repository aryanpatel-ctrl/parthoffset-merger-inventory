import { useState } from "react";
import { Tooltip } from "@chakra-ui/react";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { openPdf } from "../../../shared/doc/openPdf";
import { saveFile } from "../../../shared/doc/saveFile";
import { useCustomToast } from "../../../hooks/useCustomToast";

/** Print (the document's PDF in a new tab), or with `excel` its Excel saved; `why`: greyed, said on hover */
export default function PrintJob({ endpoint, fileName, why = "", excel = false, children = "Print", testId = "print-job" }) {
  const { showError } = useCustomToast();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await (excel ? saveFile : openPdf)(endpoint, fileName);
    } catch (e) {
      showError(excel ? "Not downloaded" : "Not printed", e?.message || "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Tooltip label={why} isDisabled={!why} shouldWrapChildren hasArrow>
      <CustomButton designType={3} onClick={go} isLoading={busy} isDisabled={!!why} style={{ height: "1.5rem", fontSize: "0.75rem" }} data-testid={testId}>{children}</CustomButton>
    </Tooltip>
  );
}
