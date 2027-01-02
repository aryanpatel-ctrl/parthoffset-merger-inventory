import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Box, HStack, Link, Tag, Text, Tooltip } from "@chakra-ui/react";
import { CheckIcon, CloseIcon, EditIcon } from "@chakra-ui/icons";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { usePermission } from "../../../hooks/usePermission";
import { CapaCloseDialog, CapaFormDialog, capaStart } from "../components/CapaDialogs";
import { CAPA_TABS, capaColour } from "../woWords";

const cut = (s, n = 60) => (s && s.length > n ? `${s.slice(0, n)}…` : s || "-");

/**
 * CAPA (Architecture Flow V3.1, in-process QC: a QC failure has its corrective and preventive action). The list by where
 * each stands, raised here or from a QC decision on rejected sheets (the operation's page opens this one with the
 * problem filled in). Open: its cause, both actions, who sees it through and by when are written; then Done with how it
 * was checked, or cancelled with why. A supplier complaint is raised on its purchase return and listed here too. The Job Sheet Preparation list's look
 */
export default function Capa() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { hasPermission } = usePermission();
  const [tab, setTab] = useState("open");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null); // { id?, number?, ...fields }
  const [closing, setClosing] = useState(null); // { row, to }
  const may = hasPermission("workOrder_qc");
  // A supplier complaint is also worked on by who works on its purchase return
  const mayOf = (r) => may || (!!r.returnId && hasPermission("purchaseReturn_update"));
  const loadCounts = useCallback(() => {
    apiClient.get("/capa?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts, reload]);
  // Opened from a QC decision (the operation's page): the form with its problem filled in
  useEffect(() => {
    if (!may || !params.get("new")) return;
    setForm({ decisionId: params.get("decision") || "", woNumber: params.get("wo") || "", seq: params.get("seq") || "", problem: params.get("problem") || "" });
    setParams({}, { replace: true });
  }, [params, setParams, may]);
  const tabs = Object.fromEntries(Object.entries(CAPA_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));
  const style = { height: "1.5rem", fontSize: "0.75rem" };

  return (
    <Box data-testid="capa">
      <Helmet><title>CAPA | Parthoffset</title></Helmet>
      <ListingLayout
        url="/capa"
        searchFields={["number"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "CAPA", value: "number", render: (r) => <b>{r.number}</b> },
          { name: "Work Order", value: "woNumber", render: (r) => (r.woNumber ? <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(r.seq ? `/admin/manufacturing/shop-floor/${r.woId}/${r.seq}` : `/admin/work-order/view/${r.woId}`)}>{r.woNumber}{r.seq ? ` operation ${r.seq}` : ""}</Link> : "-") },
          { name: "Supplier", value: "supplierName", render: (r) => (r.returnId ? <Text as="span">{r.supplierName} <Link color="blue.500" onClick={() => navigate(`/admin/inventory/purchase-return/${r.returnId}`)}>{r.returnNumber}</Link></Text> : "-") },
          { name: "Problem", value: "problem", render: (r) => <Text as="span" title={r.problem}>{cut(r.problem)}</Text> },
          { name: "Root cause", value: "rootCause", render: (r) => <Text as="span" title={r.rootCause || ""}>{cut(r.rootCause || r.cause, 40)}</Text> },
          { name: "Corrective", value: "corrective", render: (r) => <Text as="span" title={r.corrective || ""}>{cut(r.corrective, 40)}</Text> },
          { name: "Preventive", value: "preventive", render: (r) => <Text as="span" title={r.preventive || ""}>{cut(r.preventive, 40)}</Text> },
          { name: "Owner", value: "ownerName", render: (r) => r.ownerName || "-" },
          { name: "Due", value: "dueDate", render: (r) => (r.dueDate ? <Text as="span" color={r.overdue ? "red.500" : undefined} fontWeight={r.overdue ? "bold" : undefined}>{formatDate(r.dueDate)}</Text> : "-") },
          { name: "Where it stands", value: "statusWord", render: (r) => <Tag size="sm" variant="solid" bg={capaColour(r.overdue ? "overdue" : r.status)} color="white" whiteSpace="nowrap" data-state={r.status} title={r.closeNote || ""}>{r.overdue ? "Overdue" : r.statusWord}</Tag> },
        ]}
        extraButtons={(
          <>
            <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="capa-tabs" />
            {may && <CustomButton onClick={() => setForm({})} style={style} data-testid="capa-new">New CAPA</CustomButton>}
          </>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        hideRowActionsCondition={(r) => !mayOf(r) || r.status !== "open"}
        renderExtraActions={(r) => (mayOf(r) && r.status === "open" ? (
          <HStack spacing={1}>
            <Tooltip label="Write its cause and actions" closeOnClick shouldWrapChildren>
              <CustomIconButton designType={3} icon={<EditIcon color="#275B9B" />} onClick={() => setForm(capaStart(r))} aria-label="Edit" size="sm" data-testid={`capa-edit-${r.number}`} />
            </Tooltip>
            <Tooltip label={r.doneWhy ? `Done once ${r.doneWhy} is written` : "Done"} closeOnClick shouldWrapChildren>
              <CustomIconButton designType={3} icon={<CheckIcon color="#0BB783" />} isDisabled={!!r.doneWhy} onClick={() => setClosing({ row: r, to: "done" })} aria-label="Done" size="sm" data-testid={`capa-done-${r.number}`} />
            </Tooltip>
            <Tooltip label="Cancel" closeOnClick shouldWrapChildren>
              <CustomIconButton designType={3} icon={<CloseIcon color="#F64E60" boxSize={2.5} />} onClick={() => setClosing({ row: r, to: "cancel" })} aria-label="Cancel" size="sm" data-testid={`capa-cancel-${r.number}`} />
            </Tooltip>
          </HStack>
        ) : null)}
        moduleName="capa"
      />
      <CapaFormDialog start={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); setTab("open"); setReload((n) => n + 1); }} />
      <CapaCloseDialog closing={closing} onClose={() => setClosing(null)} onSaved={() => { setClosing(null); setReload((n) => n + 1); }} />
    </Box>
  );
}
