/**
 * The Orders list in the Job Sheet Preparation / ArtWork list look (owner 2026-11-18: "why is it different from ArtWork and
 * Job Sheet Preparation"): one toolbar row (search, All Categories, All Paper Types, the status tabs; Repeat an order and
 * Create on the right), the full-width table, Rows per page under it, and each row's Actions: View (the order's page,
 * where it is completed, edited or cancelled) and Edit (its form, while pending).
 */
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Button, HStack, Select, Tag, Text } from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../../hooks/usePermission";
import { fetchCachedDropdown } from "../../../../hooks/useDropdownData";
import { formatDate, formatNumber } from "../../../../shared/doc/format.js";
import { dayInIndia } from "../../../../utils/dateUtils";

const serverUrl = import.meta.env.VITE_SERVER_URL;
const RepeatJobSetupModal = lazy(() => import("./components/RepeatJobSetupModal"));

/** The tabs (the order's status codes; Cancelled is the record's own), each in its colour as the ArtWork list's */
const TABS = [
  { key: "pending", label: "Pending", color: "#DD6B20", filter: { status: 1, orderReceivedStatus: { $in: ["pending"] } } },
  { key: "complete", label: "Complete", color: "#1BC5BD", filter: { status: 1, orderReceivedStatus: { $in: ["complete"] } } },
  { key: "closed", label: "Dispatched", color: "#0073e9", filter: { status: 1, orderReceivedStatus: { $in: ["closed"] } } },
  { key: "cancelled", label: "Cancelled", color: "#E53E3E", filter: { status: 3 } },
  { key: "all", label: "All", color: "#275B9B", filter: {} },
];
const STATUS = { pending: ["Pending", "#FFA800"], complete: ["Complete", "#1BC5BD"], closed: ["Dispatched", "#0073e9"] };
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
const addDays = (day, n) => (day && Number.isFinite(Number(n)) ? new Date(Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`) + Number(n) * 864e5).toISOString().slice(0, 10) : null);
const pick = { size: "xs", fontSize: "xs", w: { base: "120px", lg: "150px" }, bg: "white", borderRadius: "md", borderColor: "#4C585B" };

export default function OrderReceived() {
  const navigate = useNavigate();
  const location = useLocation();
  const { hasPermission } = usePermission();
  const mayCreate = hasPermission("orderreceivedreport_create") || hasPermission("orderReceived_create");
  const mayChange = hasPermission("orderreceivedreport_update") || hasPermission("orderReceived_update");
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState(tabOf(new URLSearchParams(location.search).get("tab") || location.state?.activeTab));
  const [categories, setCategories] = useState([]);
  const [paperTypes, setPaperTypes] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");
  const today = useMemo(() => dayInIndia(), []);

  useEffect(() => {
    Promise.all([fetchCachedDropdown("/category", { status: 1, limit: 500 }), fetchCachedDropdown("/paper-type", { status: 1, limit: 1000 })]).then(([c, p]) => {
      const rows = (x) => (Array.isArray(x?.data) ? x.data : Array.isArray(x) ? x : []);
      setCategories(rows(c).sort((a, b) => (a.name || "").localeCompare(b.name || "")));
      setPaperTypes(rows(p).sort((a, b) => (a.name || "").localeCompare(b.name || "")));
    }).catch(() => {});
  }, []);

  const preFilters = { ...TABS.find((t) => t.key === tab).filter };
  if (categoryId) preFilters.category = categoryId;
  if (paperTypeId) preFilters.paperType = paperTypeId;

  // A repeat: the setup modal picks the earlier job, the form opens filled from it
  const repeat = (setup) => {
    const params = new URLSearchParams({ jobType: "repeat" });
    for (const k of REPEAT_FIELDS) if (setup?.[k] !== undefined && setup?.[k] !== null && setup?.[k] !== "") params.set(k, setup[k]);
    navigate(`/admin/order-received/create?${params.toString()}`);
  };
  const allowedPapers = paperTypes.filter((p) => {
    const cat = categories.find((c) => c._id === categoryId);
    const allowed = (cat?.allowedPaperTypes || []).map((id) => String(typeof id === "object" ? id._id || id : id));
    return !cat || !allowed.length || allowed.includes(String(p._id));
  });

  return (
    <>
      <Helmet><title>Orders | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}/order-received`}
        viewurl="/order-received/view"
        updateurl="/order-received/update"
        createurl="/order-received/create?jobType=new"
        searchFields={["orderNo", "poNo", "client.clientName", "product.productName"]}
        preFilters={preFilters}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Order No", value: "orderNo", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`order-row-${r.orderNo}`}>{r.orderNo}</Text> },
          { name: "PO No", value: "poNo", render: (r) => r.poNo || "-" },
          { name: "Date", value: "date", render: (r) => (r.date ? formatDate(r.date) : "-") },
          { name: "Client", value: ["client", "clientName"], render: (r) => <Text as="span" noOfLines={1} maxW="11rem" title={r.client?.clientName}>{r.client?.clientName || "-"}</Text> },
          { name: "Product", value: ["product", "productName"], render: (r) => <Text as="span" noOfLines={1} maxW="12rem" title={r.product?.productName}>{r.product?.productName || "-"}</Text> },
          { name: "Category", value: ["category", "name"], render: (r) => r.category?.name || "-" },
          { name: "Quantity", value: "totalQuantity", render: (r) => formatNumber(r.totalQuantity) },
          {
            name: "Job Type", value: "artWork", render: (r) => {
              const repeatJob = String(r.artWork || "").toLowerCase() === "repeat";
              return <span style={{ color: repeatJob ? "#0073e9" : "#1BC5BD", fontSize: "11px", fontWeight: 500 }}>{repeatJob ? "Repeat Job" : "New Job"}</span>;
            },
          },
          {
            name: "Due", value: "etc", render: (r) => {
              const due = addDays(r.date, r.etc);
              const late = due && due < today && ["pending", "complete"].includes(r.orderReceivedStatus) && r.status !== 3;
              return <Text as="span" whiteSpace="nowrap" color={late ? "red.600" : undefined} fontWeight={late ? "semibold" : undefined}>{due ? formatDate(due) : "-"}{late ? " · late" : ""}</Text>;
            },
          },
          {
            name: "Order Status", value: "orderReceivedStatus", width: "100px", render: (r) => {
              const [label, bg] = r.status === 3 ? ["Cancelled", "#E53E3E"] : STATUS[r.orderReceivedStatus] || [r.orderReceivedStatus || "-", "#6c757d"];
              return <Tag size="sm" variant="solid" bg={bg} color="white" fontSize="10px" whiteSpace="nowrap" data-status={r.status === 3 ? "cancelled" : r.orderReceivedStatus}>{label}</Tag>;
            },
          },
        ]}
        extraButtons={
          <HStack spacing={2} w="auto">
            <Select {...pick} placeholder="All Categories" aria-label="Category" value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPaperTypeId(""); }}>
              {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </Select>
            <Select {...pick} placeholder="All Paper Types" aria-label="Paper type" value={paperTypeId} onChange={(e) => setPaperTypeId(e.target.value)}>
              {allowedPapers.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
            </Select>
            <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="order-tabs" role="tablist" aria-label="Orders by status">
              {TABS.map((t) => (
                <Button key={t.key} role="tab" aria-selected={tab === t.key} size="xs" variant="ghost" borderRadius="sm" bg={tab === t.key ? "white" : "transparent"} color={tab === t.key ? t.color : "gray.600"}
                  boxShadow={tab === t.key ? "xs" : "none"} onClick={() => setTab(t.key)} _hover={{ bg: tab === t.key ? "white" : "gray.100" }} fontWeight="700" px={2.5} h="22px" fontSize="11px">
                  {t.label}
                </Button>
              ))}
            </HStack>
          </HStack>
        }
        extraButtonsRight={mayCreate ? <Button size="xs" h="1.75rem" variant="outline" borderColor="#275B9B" color="#275B9B" onClick={() => setRepeatOpen(true)}>Repeat an order</Button> : null}
        createPermission={mayCreate}
        updatePermission={mayChange}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status === 3 || r.orderReceivedStatus !== "pending"}
        moduleName="orderReceived"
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
