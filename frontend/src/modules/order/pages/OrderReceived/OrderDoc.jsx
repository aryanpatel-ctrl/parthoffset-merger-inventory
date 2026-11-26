/**
 * One Sales Order (Order Received) on the standard document page, to read (SAP: the sales order's display; Dynamics: its
 * header view): its number, status and Edit on top; where it stands in the order flow; what was ordered grouped by
 * subject, empty fields left out; who made and changed it. Edit opens the order's form.
 */
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Box } from "@chakra-ui/react";
import { Helmet } from "react-helmet";
import apiClient from "../../../../api/client";
import { usePermission } from "../../../../hooks/usePermission";
import { DocPage, FactsRow, FieldGrid, FieldSection, indicatorForStatus, ReasonDialog, StatusIndicator } from "../../../../shared/doc";
import DocLoading from "../../../../shared/doc/DocLoading";
import DocNotFound from "../../../../shared/doc/DocNotFound";
import { messageOf, useDocAction, useFlowDoc } from "../../../../shared/doc/useFlowDoc";

/** The refusals of Complete that a reason answers (the server's codes): what to ask, and the field it goes back in */
const ASKS = {
  CREDIT_LIMIT: { title: "Release it over the credit limit?", placeholder: "Why is it released (payment received, agreed by…)?", field: "creditReleaseReason" },
  DUE_TOO_SOON: { title: "Take it sooner than the lead time?", placeholder: "Why (the client agreed, it is rushed…)?", field: "soonReason" },
};
import { formatDate, formatMoney, formatNumber } from "../../../../shared/doc/format.js";
import { ChangeHistory, FlowPath, metaOf, useDocTrail } from "../../components/DocTrail";
import { dayInIndia } from "../../../../utils/dateUtils";

const dayAfter = (date, days) => (date && Number.isFinite(Number(days)) ? new Date(new Date(date).getTime() + Number(days) * 864e5) : null);

export default function OrderDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [cancelling, setCancelling] = useState(false);
  // Owner 2026-11-22 (ERPNext: a Sales Order's Close): closed short by hand, or a closed one opened for dispatch again
  const [closing, setClosing] = useState(null);
  const [asking, setAsking] = useState(null);
  const { doc: order, error: failed, reload } = useFlowDoc(`/order-received/${id}`);
  const { busy, act } = useDocAction();
  const { trail } = useDocTrail(id);

  if (failed) return <DocNotFound name="Order" backTo="/admin/order-received" backLabel="Back to the orders" error={failed} onRetry={reload} />;
  if (!order) return <DocLoading name="order" />;

  const status = order.orderReceivedStatus || "pending";
  const { label: word, color } = indicatorForStatus("order", status) ?? { label: "", color: "gray" };
  const mayEdit = (hasPermission("orderreceivedreport_update") || hasPermission("orderReceived_update")) && !["cancelled", "closed"].includes(status);
  const due = dayAfter(order.date, order.etc);
  const todayIndia = dayInIndia();
  const dueDay = due ? due.toISOString().slice(0, 10) : null;
  const late = !!dueDay && dueDay < todayIndia && ["pending", "complete"].includes(status);
  // Completing an order makes its SOB (the next step of the flow): the page's main action while it is pending
  // Completed: refused over the client's credit limit or sooner than the lead time (as SAP's credit block and ATP), it
  // asks why and sends again with the reasons given so far
  const complete = (reasons = {}) => act(
    () => apiClient.patch(`/order-received/${id}`, { orderReceivedStatus: "complete", ...reasons }), `${order.orderNo} is complete: its SOB is made`, "Not completed",
    { handle: (err) => { const code = err?.data?.errorCode; if (!ASKS[code]) return false; setAsking({ code, message: messageOf(err, ""), reasons }); return true; } },
  );
  const answer = async (reason) => {
    const reasons = { ...asking.reasons, [ASKS[asking.code].field]: reason };
    setAsking(null);
    await complete(reasons);
  };

  const cpo = (trail?.flow || []).find((d) => d.docType === "CPO");
  const amount = Number(order.totalQuantity || 0) * Number(order.rate || 0);
  const batches = Array.isArray(order.batches) ? order.batches : [];
  const supply = order.placeOfSupply?.label ? `${order.placeOfSupply.label} (${order.placeOfSupply.taxes})` : "";

  // Cancelled with a reason, while nothing made from it is still open (the server says what stops it)
  const cancel = async (reason) => {
    if (await act(() => apiClient.patch(`/order-received/${id}`, { status: 3, cancelReason: reason }), `${order.orderNo} is cancelled`, "Not cancelled")) setCancelling(false);
  };

  const mayClose = hasPermission("orderreceivedreport_close");
  const closeOrReopen = async (reason) => {
    const reopen = closing === "reopen";
    if (await act(() => apiClient.post(`/order-received/${id}/${reopen ? "reopen-for-dispatch" : "close-short"}`, { reason }), reopen ? `${order.orderNo} is open for dispatch again` : `${order.orderNo} is closed`, reopen ? "Not reopened" : "Not closed")) setClosing(null);
  };
  const mayCancel = (hasPermission("orderreceivedreport_delete") || hasPermission("orderReceived_delete") || hasPermission("orderreceivedreport_update")) && ["pending", "complete"].includes(status);
  const facts = [
    { label: "Quantity", value: `${formatNumber(order.totalQuantity)} pieces` },
    { label: late ? "Was due" : "Due", value: due ? formatDate(due) : "—", color: late ? "indicator.red.fg" : undefined },
    { label: "Customer PO", value: order.poNo || cpo?.label || "—" },
  ];
  const details = (
    <Box data-testid="order-doc">
      <FactsRow facts={facts} testId="order-facts" />
      <FieldSection label="Customer and PO">
        <FieldGrid columns={[
          [{ name: "client", label: "Client", value: order.client?.name || order.client?.clientName || "" }, { name: "cpo", label: "Customer PO", value: cpo?.label || "", display: cpo ? cpo.label : "" }],
          [{ name: "poNo", label: "PO number", value: order.poNo || "" }, { name: "poDate", label: "PO date", value: order.poDate ? formatDate(order.poDate) : "" }],
          [{ name: "mode", label: "Received by", value: order.orderMode?.name || "" }, { name: "supply", label: "Place of supply", value: supply }],
        ]} />
      </FieldSection>
      <FieldSection label="Product">
        <FieldGrid columns={[
          [{ name: "product", label: "Product", value: order.product ? `${order.product.productName}${order.product.productCode ? ` (${order.product.productCode})` : ""}` : "" }, { name: "category", label: "Category", value: order.category?.name || "" }],
          [{ name: "paper", label: "Paper type", value: order.paperType?.name || "" }, { name: "gsm", label: "GSM", value: order.gsm ? String(order.gsm) : "" }],
          [{ name: "artwork", label: "Artwork", value: order.artWork === "repeat" ? `Repeat${order.artWorkNumber ? `, ${order.artWorkNumber}` : ""}` : `New${order.artWorkNumber ? `, ${order.artWorkNumber}` : ""}` }],
        ]} />
      </FieldSection>
      <FieldSection label="Quantity and delivery">
        <FieldGrid columns={[
          [{ name: "qty", label: "Quantity", value: `${formatNumber(order.totalQuantity)} pieces` }, { name: "rate", label: "Rate", value: order.rate ? formatMoney(order.rate) : "" }, { name: "amount", label: "Amount", value: amount ? formatMoney(amount) : "" }],
          [{ name: "date", label: "Order date", value: order.date ? formatDate(order.date) : "" }, { name: "etc", label: "Days to deliver", value: order.etc ? String(order.etc) : "" }, { name: "due", label: "Due", value: due ? formatDate(due) : "" }],
          [{ name: "deliveryAt", label: "Deliver to", value: [order.deliveryAt, order.deliveryAtAddress].filter(Boolean).join(": ") }, { name: "consignee", label: "Consignee", value: [order.consigneeName, order.consigneeAddress].filter(Boolean).join(", ") }, { name: "batches", label: "Batches", value: batches.length ? batches.map((b) => `${b.batchName ?? b.name} (${formatNumber(b.qty ?? b.quantity)})`).join(", ") : "" }],
        ]} />
      </FieldSection>
      <FieldSection label="Notes" hidden={!order.extraNotes}>
        <FieldGrid columns={[[{ name: "notes", label: "Extra notes", value: order.extraNotes || "", type: "textarea" }]]} />
      </FieldSection>
    </Box>
  );

  return (
    <>
      <Helmet><title>{`${order.orderNo} | Parthoffset`}</title></Helmet>
      <DocPage
        title={order.orderNo}
        subtitle={[order.product?.productName, order.client?.name || order.client?.clientName].filter(Boolean).join(" · ")}
        indicator={<span data-testid="order-status"><StatusIndicator size="md" indicator={{ label: word, color }} /></span>}
        primaryAction={mayEdit && status === "pending" ? { label: "Complete order", onClick: () => complete(), isLoading: busy } : mayEdit ? { label: "Edit", onClick: () => navigate(`/admin/order-received/update/${id}`) } : undefined}
        secondaryAction={mayEdit && status === "pending" ? { label: "Edit", onClick: () => navigate(`/admin/order-received/update/${id}`) } : undefined}
        busy={busy}
        menu={[
          ...(mayClose && status === "complete" ? [{ label: "Close short…", onClick: () => setClosing("close") }] : []),
          ...(mayClose && status === "closed" ? [{ label: "Reopen for dispatch…", onClick: () => setClosing("reopen") }] : []),
          ...(mayCancel ? [{ label: "Cancel order…", danger: true, onClick: () => setCancelling(true) }] : []),
        ]}
        notice={late
          ? { color: "red", text: `Past its due date (${formatDate(due)}) and not dispatched yet.` }
          : status === "pending" ? { color: "blue", text: `${due ? `Due ${formatDate(due)}. ` : ""}Complete the order to make its SOB.` } : null}
        stepBar={<FlowPath trail={trail} current="OR" />}
        tabs={[
          { key: "details", label: "Order", content: details },
          { key: "history", label: "History", content: <ChangeHistory trail={trail} /> },
        ]}
        meta={metaOf(trail, { by: order.createdBy?.name, at: order.createdAt })}
      />
      <ReasonDialog isOpen={!!closing} title={closing === "reopen" ? `Reopen ${order.orderNo} for dispatch?` : `Close ${order.orderNo} short?`}
        prompt={closing === "reopen" ? "It may go on a new Job Sheet or a new dispatch again." : "Nothing more is made or dispatched for it. What it has left in finished goods stays its own: move it to another order or write it off on Finished Goods Stock."}
        placeholder={closing === "reopen" ? "Why (e.g. the client wants 2,000 more)" : "Why (e.g. the client needs no more)"}
        confirmLabel={closing === "reopen" ? "Reopen" : "Close short"} colorScheme={closing === "reopen" ? "blue" : "red"} closeLabel="Not now" busy={busy}
        onConfirm={closeOrReopen} onClose={() => setClosing(null)} />
      <ReasonDialog
        isOpen={!!asking} title={asking ? ASKS[asking.code].title : ""} prompt={asking?.message} colorScheme="blue"
        placeholder={asking ? ASKS[asking.code].placeholder : ""} confirmLabel="Complete order" closeLabel="Not now" onConfirm={answer} onClose={() => setAsking(null)}
      />
      <ReasonDialog
        isOpen={cancelling} title={`Cancel ${order.orderNo}?`} prompt="An order is cancelled once nothing made from it is open: cancel its Job Card, Job Sheet, ArtWork and SOB first. If one is still open, it says which."
        placeholder="Why is it cancelled?" confirmLabel="Cancel order" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)}
      />
    </>
  );
}
