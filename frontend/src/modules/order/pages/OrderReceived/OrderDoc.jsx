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
import { useMayEditCompleted } from "../../../../shared/roleRules";
import { DocPage, FactsRow, FieldGrid, FieldSection, getIndicator, indicatorForStatus, ReasonDialog, StatusIndicator } from "../../../../shared/doc";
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
import { dayInIndia, dayPlus } from "../../../../utils/dateUtils";

export default function OrderDoc() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayCancelCompleted = useMayEditCompleted("order");
  const [cancelling, setCancelling] = useState(false);
  // Owner 2026-11-22 (ERPNext: a Sales Order's Close): closed short by hand, or a closed one opened for dispatch again
  const [closing, setClosing] = useState(null);
  const [asking, setAsking] = useState(null);
  const [holding, setHolding] = useState(null);
  const { doc: order, error: failed, reload } = useFlowDoc(`/order-received/${id}`);
  const { busy, act } = useDocAction();
  const { trail } = useDocTrail(id);

  if (failed) return <DocNotFound name="Order" backTo="/admin/order-received" backLabel="Back to the orders" error={failed} onRetry={reload} />;
  if (!order) return <DocLoading name="order" />;

  const status = order.orderReceivedStatus || "pending";
  // Its ERPNext word from the server (statusWord: Draft, To Deliver, Completed, On Hold, Closed, Cancelled)
  const { label: word, color } = getIndicator("order", { status, statusWord: order.statusWord, onHold: order.onHold }) ?? indicatorForStatus("order", status) ?? { label: "", color: "gray" };
  const mayEdit = (hasPermission("orderreceivedreport_update") || hasPermission("orderReceived_update")) && !["cancelled", "closed"].includes(status);
  // As TEAM's: once a Job Card is made for it (open or completed) the order is not edited again; the hover says why
  const editAction = order.jobCardGenerated
    ? { label: "Edit", isDisabled: true, tooltip: `Order Received cannot be edited after Job Card is generated${order.jobCards?.length ? ` (${order.jobCards.join(", ")})` : ""}`, onClick: () => {} }
    : { label: "Edit", onClick: () => navigate(`/admin/order-received/update/${id}`) };
  // Its due day: the order's date plus its ETC days (the order form works it out the same way)
  const due = dayPlus(order.date, order.etc);
  const todayIndia = dayInIndia();
  const dueDay = due;
  const late = !!dueDay && dueDay < todayIndia && ["pending", "complete"].includes(status);
  // Completing an order makes its SOB (the next step of the flow): the page's main action while it is pending
  // Completed: refused over the client's credit limit or sooner than the lead time (as SAP's credit block and ATP), it
  // asks why and sends again with the reasons given so far
  const complete = (reasons = {}) => act(
    () => apiClient.patch(`/order-received/${id}`, { orderReceivedStatus: "complete", ...reasons }), { title: "Order completed", message: `${order.orderNo} is complete: its SOB is made` }, "Not completed",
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
    if (await act(() => apiClient.patch(`/order-received/${id}`, { status: 3, cancelReason: reason }), { title: "Order cancelled", message: `${order.orderNo} is cancelled, with its SOB and ArtWork` }, "Not cancelled")) setCancelling(false);
  };

  const mayClose = hasPermission("orderreceivedreport_close");
  const closeOrReopen = async (reason) => {
    const reopen = closing === "reopen";
    if (await act(() => apiClient.post(`/order-received/${id}/${reopen ? "reopen-for-dispatch" : "close-short"}`, { reason }), reopen ? { title: "Reopened", message: `${order.orderNo} is open for dispatch again` } : { title: "Closed short", message: `${order.orderNo} is closed: nothing more is made or dispatched for it` }, reopen ? "Not reopened" : "Not closed")) setClosing(null);
  };
  // On hold / resumed (report 2026-12-01 item 17): no Job Sheet, MR or dispatch for it while held
  const holdOrResume = async (text) => {
    const resume = holding === "resume";
    if (await act(() => apiClient.post(`/order-received/${id}/${resume ? "resume" : "hold"}`, resume ? { note: text } : { reason: text }),
      resume ? { title: "Resumed", message: `${order.orderNo} is resumed: it may be made and dispatched again` } : { title: "On hold", message: `${order.orderNo} is on hold: no Job Sheet, MR or dispatch until it is resumed` },
      resume ? "Not resumed" : "Not put on hold")) setHolding(null);
  };
  // Cancel is the delete right, as the server's; a completed order's also needs the right to change a completed order (as the list)
  const mayCancel = (hasPermission("orderreceivedreport_delete") || hasPermission("orderReceived_delete")) && (status === "pending" || (status === "complete" && mayCancelCompleted));
  const facts = [
    { label: "Quantity", value: `${formatNumber(order.totalQuantity)} pieces` },
    { label: late ? "Was due" : "Due", value: due ? formatDate(due) : "—", color: late ? "indicator.red.fg" : undefined },
    { label: "Customer PO", value: order.poNo || cpo?.label || "—" },
    // No warning box (owner 2026-12-04): a hold is its status pill and this fact (since when, by whom, why)
    ...(order.onHold ? [{ label: "On hold", color: "indicator.orange.fg", value: `${order.heldAt ? formatDate(order.heldAt) : "—"}${order.heldBy?.name ? ` (${order.heldBy.name})` : ""}${order.holdReason ? `: ${order.holdReason}` : ""}${order.heldWithCpo ? " · with its Customer PO" : ""}` }] : []),
    // Kept by the server as its dispatches and returns move (report 2026-12-01 item 19)
    // Kept by the server as its deliveries and returns move (ERPNext: delivered_qty, per_delivered)
    ...(status === "complete" || status === "closed" ? [{ label: "Delivered", value: `${formatNumber(order.deliveredQty || 0)} pieces (${formatNumber(order.perDelivered || 0)}%)` }] : []),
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
      <FieldSection label="Notes" hidden={!order.extraNotes && !order.comment}>
        <FieldGrid columns={[[{ name: "notes", label: "Extra notes", value: order.extraNotes || "", type: "textarea" }, { name: "comment", label: "Comment", value: order.comment || "", type: "textarea" }]]} />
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
        primaryAction={mayEdit && status === "pending" ? { label: "Complete order", onClick: () => complete(), isLoading: busy } : mayEdit ? editAction : undefined}
        secondaryAction={mayEdit && status === "pending" ? editAction : undefined}
        busy={busy}
        menu={[
          // ERPNext's Sales Order › Create › Production Plan: a new Job Sheet with this order's ArtWorks (refused, with why, when none is left to plan)
          ...(hasPermission("jobSheetPreparation_create") && status === "complete" && !order.onHold ? [{ label: "Create Job Sheet", onClick: () => navigate(`/admin/job-sheet-preparation/create?fromOrder=${id}`) }] : []),
          ...(mayClose && ["pending", "complete"].includes(status) && !order.onHold ? [{ label: "Hold…", onClick: () => setHolding("hold") }] : []),
          ...(mayClose && order.onHold && !order.heldWithCpo ? [{ label: "Resume…", onClick: () => setHolding("resume") }] : []),
          ...(mayClose && status === "complete" ? [{ label: "Close short…", onClick: () => setClosing("close") }] : []),
          ...(mayClose && status === "closed" ? [{ label: "Reopen for dispatch…", onClick: () => setClosing("reopen") }] : []),
          ...(mayCancel ? [{ label: "Cancel order…", danger: true, onClick: () => setCancelling(true) }] : []),
        ]}
        stepBar={<FlowPath trail={trail} current="OR" />}
        tabs={[
          { key: "details", label: "Order", content: details },
          { key: "history", label: "History", content: <ChangeHistory trail={trail} /> },
        ]}
        meta={metaOf(trail, { by: order.createdBy?.name, at: order.createdAt })}
      />
      <ReasonDialog isOpen={!!holding} title={holding === "resume" ? `Resume ${order.orderNo}?` : `Put ${order.orderNo} on hold?`}
        prompt={holding === "resume" ? "It may go on a Job Sheet, an MR and a dispatch again. A note is optional." : "No Job Sheet, MR or dispatch is made for it until it is resumed; what is in production goes on. Say why."}
        placeholder={holding === "resume" ? "A note (optional)" : "Why (e.g. payment overdue)"} minLength={holding === "resume" ? 0 : 5}
        confirmLabel={holding === "resume" ? "Resume" : "Put on hold"} colorScheme={holding === "resume" ? "blue" : "orange"} closeLabel="Not now" busy={busy}
        onConfirm={holdOrResume} onClose={() => setHolding(null)} />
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
        isOpen={cancelling} title={`Cancel ${order.orderNo}?`} prompt="Its SOB and ArtWork are cancelled with it. It is refused while a Job Sheet or Job Card made from it is open, and says which."
        placeholder="Why is it cancelled?" confirmLabel="Cancel order" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)}
      />
    </>
  );
}
