import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, FormControl, Link, Select, SimpleGrid, Tag } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../../../shared/doc";
import { StatusTabs } from "../../../shared/list/StatusParts";
import RowOpen from "../components/RowOpen";
import { usePermission } from "../../../hooks/usePermission";
import { DOWNTIME_TABS, downtimeColour, minutesWords } from "../woWords";

const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const idOf = (x) => x?._id ?? x?.id;
const select = { size: "sm", fontSize: "0.8rem" };

/**
 * Downtime (manufacturing step 11; the 40-page PDF pages 14, 35): every machine breakdown and how long it was down (to
 * its release; still down: until now), with tabs by status and the time down by machine. Machine down enters one for a
 * machine (the operation running on it is paused; one running is better entered from its operation's page). The Job
 * Sheet Preparation list's look
 */
export default function Downtime() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const [byMachine, setByMachine] = useState([]);
  const [ask, setAsk] = useState(false);
  const [opts, setOpts] = useState(null);
  const [f, setF] = useState({ machineId: "", reason: "" });
  const loadCounts = useCallback(() => {
    apiClient.get("/downtime?limit=1").then((res) => { setCounts(res?.data?.counts || {}); setByMachine(res?.data?.byMachine || []); }).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  const tabs = Object.fromEntries(Object.entries(DOWNTIME_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  const may = hasPermission("workOrder_downtime");
  const openDown = () => {
    apiClient.get("/downtime/options").then((res) => { setOpts(res.data); setF({ machineId: idOf(res.data.machines[0]) || "", reason: res.data.reasons[0]?.code || "" }); setAsk(true); });
  };

  return (
    <Box data-testid="downtime">
      <Helmet><title>Downtime | Parthoffset</title></Helmet>
      <ListingLayout
        url="/downtime"
        searchFields={["number"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        columns={[
          { name: "Entry", value: "number", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/manufacturing/downtime/view/${idOf(r)}`)}>{r.number}</Link> },
          { name: "Machine", value: "machineName", render: (r) => r.machineName },
          { name: "Why", value: "reasonLabel", render: (r) => `${r.reasonLabel}${r.fault ? `: ${r.fault}` : ""}` },
          { name: "Stopped", value: "woNumber", render: (r) => (r.woNumber ? `${r.woNumber} operation ${r.seq}` : "Nothing running") },
          { name: "From", value: "startedAt", render: (r) => when(r.startedAt) },
          { name: "Released", value: "releasedAt", render: (r) => (r.releasedAt ? when(r.releasedAt) : "-") },
          { name: "Down for", value: "minutes", render: (r) => minutesWords(r.minutes) },
          { name: "Status", value: "status", render: (r) => <Tag size="sm" variant="solid" bg={downtimeColour(r.status)} color="white" whiteSpace="nowrap">{r.statusWord}</Tag> },
        ]}
        extraButtons={(
          <>
            <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="downtime-tabs" />
            {may && <CustomButton onClick={openDown} style={style} data-testid="downtime-new">Machine down</CustomButton>}
          </>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        extraActionsInMenu
        renderExtraActions={(r) => <RowOpen onOpen={() => navigate(`/admin/manufacturing/downtime/view/${idOf(r)}`)} />}
        moduleName="downtime"
      />
      {byMachine.length > 0 && (
        <Box px={4} pb={4} fontSize="0.75rem" data-testid="downtime-by-machine">
          <b>Down by machine: </b>{byMachine.map((m) => `${m.machineName} ${minutesWords(m.minutes)} (${m.entries})`).join(", ")}
        </Box>
      )}
      <ReasonDialog
        isOpen={ask}
        title="Machine down"
        prompt="The operation running on it is paused. Until maintenance releases it, nothing is placed, started or resumed on it."
        placeholder="The fault (what is broken)"
        confirmLabel="Machine down"
        minLength={0}
        validate={() => (!f.machineId ? "Choose the machine" : !f.reason ? "Choose the reason" : "")}
        onClose={() => setAsk(false)}
        onConfirm={async (fault) => {
          const res = await apiClient.post("/downtime", { machineId: f.machineId, reason: f.reason, fault: fault || null });
          setAsk(false);
          navigate(`/admin/manufacturing/downtime/view/${idOf(res.data)}`);
        }}
      >
        {opts && (
          <SimpleGrid columns={2} spacing={2} mb={2}>
            <FormControl><CustomFormLabel>Machine</CustomFormLabel>
              <Select {...select} value={f.machineId} onChange={(e) => setF((x) => ({ ...x, machineId: e.target.value }))} aria-label="Machine">
                {opts.machines.map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
              </Select></FormControl>
            <FormControl><CustomFormLabel>Why</CustomFormLabel>
              <Select {...select} value={f.reason} onChange={(e) => setF((x) => ({ ...x, reason: e.target.value }))} aria-label="Why">
                {opts.reasons.map((r) => <option key={r.code} value={r.code}>{r.label}{r.needsNote ? " (say the fault)" : ""}</option>)}
              </Select></FormControl>
          </SimpleGrid>
        )}
      </ReasonDialog>
    </Box>
  );
}
