import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import apiClient from "../../../api/client";
import { ENDPOINTS } from "../../../api/endpoints";
import { invalidateRelated, getErrorMessage } from "../../../api/query";
import { grnService, purchaseOrderService } from "../../../api/services/inventoryModule.service";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { docUrlOf } from "../utils/docLifecycle";

const bodyOf = (r) => r?.data?.data ?? r?.data ?? r;
const rowsOf = (r) => {
  const b = bodyOf(r);
  return Array.isArray(b) ? b : Array.isArray(b?.data) ? b.data : Array.isArray(b?.docs) ? b.docs : [];
};

/**
 * Create GRN on a PO (owner 2026-11-16): one click makes the draft GRN at once, with every line still due (ordered −
 * received − closed short − in GRNs not checked yet) into the first store bin, and opens its page; the storekeeper changes the received
 * quantities and bins there (Edit) and sends it to Quality Check. A draft already open on the PO is opened instead of making a second one.
 * As ERPNext's PO › Create › Purchase Receipt, saved straight away.
 */
export default function useGrnDraft() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { showSuccess, showError } = useCustomToast();
  const [busyPo, setBusyPo] = useState(null);
  const running = useRef(false);

  const start = async (poId) => {
    if (!poId || running.current) return;
    running.current = true;
    setBusyPo(poId);
    try {
      // A draft GRN already open on this PO: that one
      const filter = encodeURIComponent(JSON.stringify({ purchaseOrder: poId, grnStatus: "draft" }));
      const open = rowsOf(await apiClient.get(`${ENDPOINTS.GRN.LIST}?filter=${filter}&limit=5`));
      if (open.length) {
        showSuccess("Draft GRN already open", `${open[0].grnNumber || "The draft"} is waiting: check it and send it to Quality Check`);
        navigate(docUrlOf("grn", open[0]._id));
        return;
      }
      const po = bodyOf(await purchaseOrderService.getById(poId));
      // Still open: pending less what GRNs not checked yet (at QC) already hold (the server's openToReceiveQty)
      const items = (po?.items || []).map((l, index) => ({
        poItemIndex: index,
        receivedQty: l.openToReceiveQty ?? Math.max(0, (Number(l.quantity) || 0) - (Number(l.receivedQty) || 0) - (Number(l.shortClosedQty) || 0) - (Number(l.inOpenGrnsQty) || 0)),
      })).filter((l) => l.receivedQty > 0);
      if (!items.length) {
        const held = [...new Set((po?.items || []).map((l) => l.openGrnNumbers).filter(Boolean))].join(", ");
        showError("Nothing left to receive", held
          ? `What is still due is on ${held}, not checked yet: it is received there.`
          : "Every line of this PO is received or closed short.");
        return;
      }
      // Where the goods go: a GRN needs a store bin (the server refuses one without). The first active store bin of
      // the plant; the storekeeper changes it with Edit when it goes elsewhere
      const bins = rowsOf(await apiClient.get(`${ENDPOINTS.GRN.LIST.replace(/\/grn$/, "")}/locations/dropdown`));
      const store = bins.find((b) => b.locationType === "warehouse");
      if (!store) {
        showError("No store bin", "Add a store location (Stores) first: a GRN needs a bin to put the goods in.");
        return;
      }
      const made = bodyOf(await grnService.create({ purchaseOrder: poId, receiptDate: new Date().toISOString(), receivingWarehouse: store._id, items }));
      invalidateRelated(queryClient, "grn");
      showSuccess("Draft GRN made", `${made?.grnNumber || "The draft"}: check the received quantities and bins, then send it to Quality Check`);
      navigate(docUrlOf("grn", made?._id));
    } catch (error) {
      showError("Could not make the GRN", getErrorMessage(error, "The draft GRN was not made"));
    } finally {
      running.current = false;
      setBusyPo(null);
    }
  };

  return { start, busyPo };
}
