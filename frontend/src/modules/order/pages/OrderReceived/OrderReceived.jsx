/**
 * The Orders list, in the one list look (owner 2026-11-09, as the current app's lists): search; All Categories and All
 * Paper Types; the tabs as one toggle with their counts; the columns Order No, PO, Date, Client, Product, Category,
 * Quantity, Job Type, Due (late in red) and Status, sorted by the header; a row opens the order's page, where it is
 * completed, edited or cancelled; ⋯ opens it or its form. New order, or a repeat of an earlier job.
 */
import { Suspense, lazy, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Button, Text } from "@chakra-ui/react";
import { usePermission } from "../../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../../shared/doc/format.js";
import { categoryFilters, ListReport, ListStatus, useCategoryFilters, useListReport } from "../../../../shared/list";
import { dayInIndia } from "../../../../utils/dateUtils";

const RepeatJobSetupModal = lazy(() => import("./components/RepeatJobSetupModal"));

const TABS = [
  { key: "pending", label: "Pending", query: "status=pending", count: (c) => c?.byStatus?.pending, tone: "orange" },
  { key: "complete", label: "Complete", query: "status=complete", count: (c) => c?.byStatus?.complete, tone: "green" },
  { key: "closed", label: "Dispatched", query: "status=closed", count: (c) => c?.byStatus?.closed, tone: "blue" },
  { key: "cancelled", label: "Cancelled", query: "status=cancelled", count: (c) => c?.byStatus?.cancelled, tone: "red" },
  { key: "all", label: "All", query: "", count: (c) => c?.total, tone: "blue" },
];
const FILTERS = ["categoryId", "paperTypeId"];
/** A tab asked by another page (the home page's card, an older link): its words as this list's */
const tabOf = (asked) => {
  const t = String(asked || "").toLowerCase();
  if (["complete", "completed", "done"].includes(t)) return "complete";
  if (["closed", "dispatched"].includes(t)) return "closed";
  if (["cancelled", "deleted"].includes(t)) return "cancelled";
  if (t === "all") return "all";
  return "pending";
};
const REPEAT_FIELDS = ["date", "productId", "categoryId", "clientId", "paperTypeId", "paperTypeLabel", "gsm", "gsmBaseline", "gsmChangeReason", "gsmEffectiveDate", "artWorkNumber", "totalQuantity", "size", "rate", "rateBaseline", "rateChangeReason", "rateEffectiveDate", "jobCardNo"];

export default function OrderReceived() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayCreate = hasPermission("orderreceivedreport_create") || hasPermission("orderReceived_create");
  const mayChange = hasPermission("orderreceivedreport_update") || hasPermission("orderReceived_update");
  const [repeatOpen, setRepeatOpen] = useState(false);
  const report = useListReport({ name: "orders", path: "/order-received/rows", countsPath: "/order-received/counts", tabs: TABS, filters: FILTERS, tabOf });
  const options = useCategoryFilters();
  const today = useMemo(() => dayInIndia(), []);

  // A repeat: the setup modal picks the earlier job, the form opens filled from it
  const repeat = (setup) => {
    const params = new URLSearchParams({ jobType: "repeat" });
    for (const k of REPEAT_FIELDS) if (setup?.[k] !== undefined && setup?.[k] !== null && setup?.[k] !== "") params.set(k, setup[k]);
    navigate(`/admin/order-received/create?${params.toString()}`);
  };

  const columns = [
    { key: "number", header: "Order No", sort: "number", render: (r) => <Text fontWeight="semibold" color="fg.heading">{r.number}</Text> },
    { key: "po", header: "PO No", render: (r) => <Text fontSize="sm" color="fg.muted">{r.poNo || ""}</Text> },
    { key: "date", header: "Date", sort: "orderDate", render: (r) => <Text whiteSpace="nowrap">{formatDate(r.orderDate)}</Text> },
    { key: "client", header: "Client", sort: "client", render: (r) => r.clientName },
    { key: "product", header: "Product", sort: "product", render: (r) => r.productName },
    { key: "category", header: "Category", render: (r) => r.categoryName },
    { key: "quantity", header: "Quantity", sort: "quantity", isNumeric: true, render: (r) => formatNumber(r.quantity) },
    { key: "kind", header: "Job Type", render: (r) => <ListStatus label={r.artworkKind === "repeat" ? "Repeat Job" : "New Job"} tone={r.artworkKind === "repeat" ? "blue" : "teal"} /> },
    {
      key: "due", header: "Due", sort: "dueDate", render: (r) => {
        const late = r.dueDate && r.dueDate < today && ["pending", "complete"].includes(r.status);
        return <Text whiteSpace="nowrap" color={late ? "indicator.red.fg" : undefined} fontWeight={late ? "semibold" : undefined}>{r.dueDate ? formatDate(r.dueDate) : ""}{late ? " · late" : ""}</Text>;
      },
    },
    { key: "status", header: "Status", sort: "status", render: (r) => <ListStatus type="order" doc={r} /> },
  ];

  return (
    <>
      <Helmet><title>Orders | Parthoffset</title></Helmet>
      <ListReport
        report={report} testId="order-list" tabs={TABS} tabsLabel="Orders by status" filters={categoryFilters(report, options)}
        search={{ placeholder: "Search order, PO, client or product", label: "Search orders" }}
        actions={mayCreate && (
          <>
            <Button size="sm" variant="secondary" onClick={() => setRepeatOpen(true)}>Repeat an order</Button>
            <Button size="sm" variant="primary" onClick={() => navigate("/admin/order-received/create?jobType=new")}>New order</Button>
          </>
        )}
        columns={columns} rowTestId={(r) => `order-row-${r.number}`} onRowClick={(r) => navigate(`/admin/order-received/view/${r._id}`)}
        rowMenu={(r) => [
          { label: "Open", onClick: () => navigate(`/admin/order-received/view/${r._id}`) },
          { label: "Edit", onClick: () => navigate(`/admin/order-received/update/${r._id}`), hidden: !mayChange || r.status !== "pending" },
        ]}
        empty="No orders here"
      />
      {/* Loaded the first time Repeat Order is pressed (C4: 1,340 lines most visits never open) */}
      {repeatOpen && (
        <Suspense fallback={null}>
          <RepeatJobSetupModal isOpen onClose={() => setRepeatOpen(false)} onProceed={repeat} />
        </Suspense>
      )}
    </>
  );
}
