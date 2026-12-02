import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Radio, RadioGroup, Stack, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import ErpDialog from "../../../shared/erp/ErpDialog";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { usePermission } from "../../../hooks/usePermission";
import { formatDate, formatNumber } from "../../../shared/doc/format.js";
import { StatusBadge, StatusTabs } from "../components/JobSheetParts";

const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["draft", "completed"] },
  draft: { label: "Draft", color: "#E53E3E", statuses: ["draft"] },
  completed: { label: "Completed", color: "#1BC5BD", statuses: ["completed"] },
  cancelled: { label: "Cancelled", color: "#4A5568", statuses: ["cancelled"] },
};

/**
 * Subcontracting Receipts (ERPNext's, owner 2026-12-02): what came back from job workers against their orders, its QC
 * (Accepted / Rejected Qty). Made from the order (Create Subcontracting Receipt)
 */
/** Create (owner 2026-12-02): pick the Subcontracting Order whose goods came back; the receipt is filled from what was transferred against it */
function PickOrder({ isOpen, onClose, onPick, busy }) {
  const [orders, setOrders] = useState(null);
  const [picked, setPicked] = useState("");
  useEffect(() => {
    if (!isOpen) return;
    setPicked("");
    const filter = encodeURIComponent(JSON.stringify({ $and: [{ scoStatus: { $in: ["partial_material_transferred", "material_transferred", "partially_received"] } }] }));
    apiClient.get(`/subcontracting-order?page=1&limit=200&filter=${filter}`).then((res) => setOrders((res.data?.data ?? []).filter((o) => o.out > 0))).catch(() => setOrders([]));
  }, [isOpen]);
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title="New Subcontracting Receipt" testId="scr-pick" saveLabel="Create" saveDisabled={!picked} busy={busy} onSave={() => onPick(picked)}
      prompt="The Subcontracting Order whose goods came back: the receipt is filled from what was transferred against it (each challan, what went and what is still at the job worker).">
      {!orders ? <Text fontSize="sm">Loading…</Text> : !orders.length ? <Text fontSize="sm" color="fg.subtle">No order has goods at a job worker now.</Text> : (
        <RadioGroup value={picked} onChange={setPicked}>
          <Stack spacing={2}>
            {orders.map((o) => (
              <Radio key={o._id} value={o._id} data-testid={`scr-pick-${o.number}`}>
                <Text as="span" fontSize="sm">{`${o.number} · ${o.supplierName} · ${o.service} · ${o.jobNumber}: ${formatNumber(o.out)} ${o.uom} at the job worker`}</Text>
              </Radio>
            ))}
          </Stack>
        </RadioGroup>
      )}
    </ErpDialog>
  );
}

export default function SubcontractingReceipts() {
  const navigate = useNavigate();
  const { busy, act } = useDocAction();
  const [picking, setPicking] = useState(false);
  const create = async (orderId) => {
    const made = await act(() => apiClient.post(`/subcontracting-order/${orderId}/receipt`, {}), { title: "Subcontracting Receipt", message: "A draft receipt is made: enter what came back and its QC, then Submit" }, "Not made");
    if (made?.data) { setPicking(false); navigate(`/admin/manufacturing/subcontracting-receipt/edit/${made.data._id}`); }
  };
  const { hasPermission } = usePermission();
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("all");
  return (
    <>
      <Helmet><title>Subcontracting Receipts | Parthoffset</title></Helmet>
      <ListingLayout
        url="/subcontracting-receipt"
        viewurl="/manufacturing/subcontracting-receipt"
        updateurl="/manufacturing/subcontracting-receipt/edit"
        searchFields={["number"]}
        preFilters={{ scrStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        columns={[
          { name: "Subcontracting Receipt", value: "number", render: (r) => <Text as="span" fontWeight="semibold" data-testid={`scr-${r.number}`}>{r.number}</Text> },
          { name: "Date", value: "postingDate", sortValue: null, render: (r) => formatDate(r.postingDate) },
          { name: "Job Worker", value: "supplierName", sortValue: null, render: (r) => <Text as="span" noOfLines={1} maxW="14rem">{r.supplierName}</Text> },
          { name: "Subcontracting Order", value: "scoNumber", sortValue: null, render: (r) => r.scoNumber },
          { name: "Their Challan", value: "supplierDocNo", sortValue: null, render: (r) => r.supplierDocNo || "-" },
          { name: "Received", value: "received", sortValue: null, render: (r) => `${formatNumber(r.received ?? 0)} ${r.uom ?? ""}` },
          { name: "Accepted", value: "totalAccepted", sortValue: null, render: (r) => formatNumber(r.totalAccepted ?? 0) },
          { name: "Rejected", value: "totalRejected", sortValue: null, render: (r) => formatNumber(r.totalRejected ?? 0) },
          { name: "Receipt Status", value: "scrStatus", sortValue: null, render: (r) => <StatusBadge tabs={TABS} status={r.status} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="scr-tabs" />}
        createPermission={hasPermission("jobcardgenerate_update")}
        onCreateClick={() => setPicking(true)}
        updatePermission={hasPermission("jobcardgenerate_update")}
        deletePermission={false}
        viewPermission
        disableEditCondition={(r) => r.status !== "draft"}
        moduleName="subcontractingReceipts"
      />
      <PickOrder isOpen={picking} onClose={() => setPicking(false)} onPick={create} busy={busy} />
    </>
  );
}
