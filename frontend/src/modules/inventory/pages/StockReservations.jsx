import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, FormControl, HStack, Input, Link, Tag, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../../../shared/doc";
import { docPageOf } from "../../../shared/doc/docPages.js";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { usePermission } from "../../../hooks/usePermission";
import { dayIn } from "../../../utils/companyTime";

const idOf = (x) => x?._id ?? x?.id;
const n3 = (v) => Number(v ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const today = () => dayIn();
const plus = (days) => dayIn(new Date(Date.now() + days * 864e5));

const HOLD_TABS = {
  all: { label: "All", color: "#275B9B" },
  reserved: { label: "Reserved", color: "#0BB783" },
  ending: { label: "Ending soon", color: "#FFA800" },
  expired: { label: "Expired", color: "#F64E60" },
  released: { label: "Released", color: "#8950FC" },
  done: { label: "Done", color: "#6c757d" },
};
const STATUS = {
  reserved: { label: "Reserved", color: "#0BB783" },
  ending: { label: "Ending soon", color: "#FFA800" },
  expired: { label: "Expired", color: "#F64E60" },
  released: { label: "Released", color: "#8950FC" },
  consumed: { label: "Consumed", color: "#6c757d" },
  closed: { label: "Closed", color: "#6c757d" },
};
/** Reserved in full, in part, or not at all: said by the status of a line still holding */
const wordOf = (r) => (r.status !== "reserved" && r.status !== "ending" ? STATUS[r.status]?.label
  : r.reserved <= 0 ? "Not reserved" : r.short > 0 ? "Part reserved" : STATUS[r.status].label);
const endsOf = (r) => (r.firm ? "Kept while the job runs" : !r.ends ? "No last day"
  : r.daysLeft < 0 ? `${formatDate(r.ends)} (${-r.daysLeft} day${r.daysLeft === -1 ? "" : "s"} ago)`
  : r.daysLeft === 0 ? `${formatDate(r.ends)} (today)` : `${formatDate(r.ends)} (${r.daysLeft} day${r.daysLeft === 1 ? "" : "s"})`);

/**
 * Stock Reservations (Architecture Flow V3.1: stock reserved against a job, with reserved / consumed / released and an
 * expiry): one row for each approved material line of a job. What the job needs, what was issued to it, what stock is
 * held for it now, and the last day of that hold. The MR approver keeps it longer (Extend), gives it up (Release) or
 * takes it again (Reserve again). The Job Sheet Preparation list's look
 */
export default function StockReservations() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("materialRequisition_approve");
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const [reload, setReload] = useState(0);
  const [extend, setExtend] = useState(null); // { row, until }
  const [release, setRelease] = useState(null);
  const [again, setAgain] = useState(null);
  useEffect(() => {
    apiClient.get("/stock-reservations?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, [reload]);
  const all = Object.values(counts).reduce((t, n) => t + Number(n || 0), 0);
  const tabs = Object.fromEntries(Object.entries(HOLD_TABS).map(([k, t]) => {
    const n = k === "all" ? (Object.keys(counts).length ? all : undefined) : counts[k];
    return [k, { ...t, label: n === undefined ? t.label : `${t.label} (${n})` }];
  }));
  const done = () => setReload((n) => n + 1);
  const style = { height: "1.5rem", fontSize: "0.7rem", minWidth: "auto", padding: "0 0.5rem" };
  const open = (r) => r.status === "reserved" || r.status === "ending" || r.status === "expired";
  const why = mayChange ? "" : "Only who may approve an MR changes a reservation";

  return (
    <Box data-testid="stock-reservations">
      <Helmet><title>Stock Reservations | Parthoffset</title></Helmet>
      <ListingLayout
        url="/stock-reservations"
        searchFields={["mrNumber", "jobNumber", "itemName"]}
        preFilters={tab === "all" ? undefined : { holdTab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Job", value: "jobNumber", render: (r) => (r.jobNumber && docPageOf(r.jobType, r.jobId)
            ? <Link color="blue.500" fontWeight="bold" onClick={() => navigate(docPageOf(r.jobType, r.jobId))}>{r.jobNumber}</Link> : <b>{r.jobNumber || "-"}</b>) },
          { name: "MR", value: "mrNumber", render: (r) => <Link color="blue.500" onClick={() => navigate(docPageOf("MR", r.mrId))}>{r.mrNumber}</Link> },
          { name: "Item", value: "itemName", render: (r) => <>{r.itemName}{r.specification && <Text fontSize="xs" color="gray.500">{r.specification}</Text>}</> },
          { name: "Reservation", value: "holdState", render: (r) => <Tag size="sm" variant="solid" bg={STATUS[r.status]?.color} color="white" whiteSpace="nowrap" data-state={r.status}>{wordOf(r)}</Tag> },
          { name: "Needs", value: "need", render: (r) => `${n3(r.need)} ${r.uom}` },
          { name: "Consumed", value: "consumed", render: (r) => n3(r.consumed) },
          { name: "Reserved", value: "reserved", render: (r) => <Text as="span" fontWeight="semibold">{n3(r.reserved)}</Text> },
          { name: "Short", value: "short", render: (r) => (r.short > 0 ? <Text as="span" color="#F64E60" fontWeight="semibold">{n3(r.short)}</Text> : "-") },
          { name: "Released", value: "released", render: (r) => (r.released > 0
            ? <Tooltip label={r.releaseReason || (r.status === "expired" ? "Past its last day" : "")}><Text as="span">{n3(r.released)}</Text></Tooltip> : "-") },
          { name: "Reserved since", value: "heldSince", render: (r) => (r.heldSince ? formatDate(r.heldSince) : "-") },
          { name: "Last day", value: "ends", render: (r) => (r.status === "consumed" || r.status === "closed" ? "-" : endsOf(r)) },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="hold-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        hideRowActionsCondition={(r) => !(open(r) || r.status === "released")}
        actionsWidth="190px"
        renderExtraActions={(r) => (
          <Tooltip label={why} shouldWrapChildren>
            <HStack spacing={1}>
              {open(r) && !r.firm && <CustomButton style={style} isDisabled={!mayChange} onClick={() => setExtend({ row: r, until: r.ends && r.ends > today() ? r.ends : plus(7) })} data-testid={`hold-extend-${r.mrNumber}`}>Extend</CustomButton>}
              {open(r) && <CustomButton style={style} designType={2} isDisabled={!mayChange} onClick={() => setRelease(r)} data-testid={`hold-release-${r.mrNumber}`}>Release</CustomButton>}
              {r.status === "released" && <CustomButton style={style} isDisabled={!mayChange} onClick={() => setAgain(r)} data-testid={`hold-reserve-${r.mrNumber}`}>Reserve again</CustomButton>}
            </HStack>
          </Tooltip>
        )}
        moduleName="stock-reservations"
      />
      <ReasonDialog
        isOpen={!!extend}
        title={extend ? `Keep ${extend.row.itemName} for ${extend.row.jobNumber || extend.row.mrNumber}` : ""}
        prompt={extend ? `${n3(extend.row.left)} ${extend.row.uom} still to issue. ${extend.row.ends ? `Its last day is ${formatDate(extend.row.ends)}.` : "It has no last day now."}` : ""}
        placeholder="Why it is kept longer"
        confirmLabel="Extend"
        colorScheme="blue"
        minLength={3}
        validate={() => (!extend?.until ? "Give the day" : extend.until < today() ? "The day can't be before today" : "")}
        onClose={() => setExtend(null)}
        onConfirm={async (reason) => { await apiClient.post(`/stock-reservations/${idOf(extend.row)}/extend`, { until: extend.until, reason }); setExtend(null); done(); }}
      >
        {extend && (
          <FormControl mb={2} maxW="12rem"><CustomFormLabel>Reserved until</CustomFormLabel>
            <Input size="sm" fontSize="0.8rem" type="date" min={today()} value={extend.until} onChange={(e) => setExtend((x) => ({ ...x, until: e.target.value }))} aria-label="Reserved until" /></FormControl>
        )}
      </ReasonDialog>
      <ReasonDialog
        isOpen={!!release}
        title={release ? `Release ${release.itemName} of ${release.jobNumber || release.mrNumber}` : ""}
        prompt={release ? `${n3(release.reserved)} ${release.uom} is held for it now. Released, it keeps only what was bought and received for it; the rest is free for other jobs.` : ""}
        placeholder="Why it is released"
        confirmLabel="Release"
        minLength={3}
        onClose={() => setRelease(null)}
        onConfirm={async (reason) => { await apiClient.post(`/stock-reservations/${idOf(release)}/release`, { reason }); setRelease(null); done(); }}
      />
      <ReasonDialog
        isOpen={!!again}
        title={again ? `Reserve ${again.itemName} for ${again.jobNumber || again.mrNumber} again` : ""}
        prompt="It takes stock again, after the jobs holding now."
        placeholder="Note (optional)"
        confirmLabel="Reserve again"
        colorScheme="blue"
        minLength={0}
        onClose={() => setAgain(null)}
        onConfirm={async () => { await apiClient.post(`/stock-reservations/${idOf(again)}/reserve`, {}); setAgain(null); done(); }}
      />
    </Box>
  );
}
