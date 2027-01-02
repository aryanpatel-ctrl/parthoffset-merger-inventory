import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, FormControl, HStack, Input, Select, SimpleGrid, Tag, Tooltip } from "@chakra-ui/react";
import { CheckIcon, CloseIcon } from "@chakra-ui/icons";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { ReasonDialog } from "../../../shared/doc";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { usePermission } from "../../../hooks/usePermission";
import { MAINTENANCE_TABS, maintenanceColour, minutesWords } from "../woWords";

const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "-");
const idOf = (x) => x?._id ?? x?.id;
const box = { size: "sm", fontSize: "0.8rem" };
const EMPTY = { machineId: "", from: "", to: "" };

/**
 * Planned Maintenance (Architecture Flow V3.1, scheduling): a time a machine is kept free for its maintenance. While
 * it is planned no card is placed on that machine in that time; done or cancelled gives the time back. The Job Sheet
 * Preparation list's look
 */
export default function Maintenance() {
  const { hasPermission } = usePermission();
  const [tab, setTab] = useState("planned");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [counts, setCounts] = useState({});
  const [reload, setReload] = useState(0);
  const [ask, setAsk] = useState(false);
  const [machines, setMachines] = useState([]);
  const [f, setF] = useState(EMPTY);
  const [closing, setClosing] = useState(null); // { row, to: "done" | "cancel" }
  const loadCounts = useCallback(() => {
    apiClient.get("/maintenance?limit=1").then((res) => setCounts(res?.data?.counts || {})).catch(() => setCounts({}));
  }, []);
  useEffect(() => { loadCounts(); }, [loadCounts, reload]);
  const tabs = Object.fromEntries(Object.entries(MAINTENANCE_TABS).map(([k, t]) => [k, { ...t, label: counts[k] === undefined ? t.label : `${t.label} (${counts[k]})` }]));
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  const may = hasPermission("workOrder_downtime");
  const openPlan = () => {
    apiClient.get("/maintenance/options").then((res) => { const list = res?.data?.machines || []; setMachines(list); setF({ ...EMPTY, machineId: idOf(list[0]) || "" }); setAsk(true); });
  };
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  return (
    <Box data-testid="maintenance">
      <Helmet><title>Planned Maintenance | Parthoffset</title></Helmet>
      <ListingLayout
        url="/maintenance"
        searchFields={["machineName"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Machine", value: "machineName", render: (r) => <b>{r.machineName}</b> },
          { name: "Work", value: "work", render: (r) => r.work },
          { name: "From", value: "startsAt", render: (r) => when(r.startsAt) },
          { name: "To", value: "endsAt", render: (r) => when(r.endsAt) },
          { name: "Kept free for", value: "minutes", render: (r) => minutesWords(r.minutes) },
          { name: "Where it stands", value: "statusWord", render: (r) => <Tag size="sm" variant="solid" bg={maintenanceColour(r.status)} color="white" whiteSpace="nowrap" data-state={r.status}>{r.statusWord}</Tag> },
          { name: "Note", value: "note", render: (r) => r.note || "-" },
        ]}
        extraButtons={(
          <>
            <StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="maintenance-tabs" />
            {may && <CustomButton onClick={openPlan} style={style} data-testid="maintenance-new">Plan maintenance</CustomButton>}
          </>
        )}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        hideRowActionsCondition={(r) => !may || r.status !== "planned"}
        renderExtraActions={(r) => (may && r.status === "planned" ? (
          <HStack spacing={1}>
            <Tooltip label="Done" closeOnClick shouldWrapChildren>
              <CustomIconButton designType={3} icon={<CheckIcon color="#0BB783" />} onClick={() => setClosing({ row: r, to: "done" })} aria-label="Done" size="sm" data-testid={`maintenance-done-${idOf(r)}`} />
            </Tooltip>
            <Tooltip label="Cancel" closeOnClick shouldWrapChildren>
              <CustomIconButton designType={3} icon={<CloseIcon color="#F64E60" boxSize={2.5} />} onClick={() => setClosing({ row: r, to: "cancel" })} aria-label="Cancel" size="sm" data-testid={`maintenance-cancel-${idOf(r)}`} />
            </Tooltip>
          </HStack>
        ) : null)}
        moduleName="maintenance"
      />
      <ReasonDialog
        isOpen={ask}
        title="Plan maintenance"
        prompt="No card is placed on the machine in this time."
        placeholder="The work (e.g. monthly service, blanket change)"
        confirmLabel="Plan"
        colorScheme="blue"
        minLength={3}
        validate={() => (!f.machineId ? "Choose the machine" : !f.from ? "Say when it starts" : !f.to ? "Say when it ends" : f.to <= f.from ? "It ends after it starts" : "")}
        onClose={() => setAsk(false)}
        onConfirm={async (work) => {
          await apiClient.post("/maintenance", { machineId: f.machineId, from: f.from, to: f.to, work });
          setAsk(false);
          setTab("planned");
          setReload((n) => n + 1);
        }}
      >
        <SimpleGrid columns={3} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Machine</CustomFormLabel>
            <Select {...box} value={f.machineId} onChange={set("machineId")} aria-label="Machine">
              {machines.map((m) => <option key={idOf(m)} value={idOf(m)}>{m.name}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>From</CustomFormLabel>
            <Input {...box} type="datetime-local" value={f.from} onChange={set("from")} aria-label="From" /></FormControl>
          <FormControl><CustomFormLabel>To</CustomFormLabel>
            <Input {...box} type="datetime-local" value={f.to} min={f.from || undefined} onChange={set("to")} aria-label="To" /></FormControl>
        </SimpleGrid>
      </ReasonDialog>
      <ReasonDialog
        isOpen={!!closing}
        title={closing?.to === "done" ? `Maintenance done: ${closing?.row?.machineName}` : `Cancel maintenance: ${closing?.row?.machineName}`}
        prompt={`${closing?.row?.work || ""} (${when(closing?.row?.startsAt)} to ${when(closing?.row?.endsAt)}). The machine's time is free again.`}
        placeholder={closing?.to === "done" ? "What was done (optional)" : "Why it is cancelled"}
        confirmLabel={closing?.to === "done" ? "Done" : "Cancel maintenance"}
        colorScheme={closing?.to === "done" ? "green" : "red"}
        minLength={closing?.to === "done" ? 0 : 5}
        onClose={() => setClosing(null)}
        onConfirm={async (said) => {
          await apiClient.post(`/maintenance/${idOf(closing.row)}/${closing.to}`, closing.to === "done" ? { note: said || null } : { reason: said });
          setClosing(null);
          setReload((n) => n + 1);
        }}
      />
    </Box>
  );
}
