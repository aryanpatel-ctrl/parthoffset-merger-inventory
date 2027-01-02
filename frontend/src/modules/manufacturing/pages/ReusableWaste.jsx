import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { Box, Flex, FormControl, Input, Link, Select, SimpleGrid, Tag, Text, Tooltip } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { ReasonDialog } from "../../../shared/doc";
import { formatDate } from "../../../shared/doc/format.js";
import { StatusTabs } from "../../../shared/list/StatusParts";
import { usePermission } from "../../../hooks/usePermission";
import FigureTile from "../components/FigureTile";
import { REUSABLE_TABS } from "../woWords";

const idOf = (x) => x?._id ?? x?.id;
const n = (v) => Number(v ?? 0).toLocaleString("en-IN");
const box = { size: "sm", fontSize: "0.8rem" };

/**
 * Reusable Waste (owner 2027-01-01): the waste sheets of a process that are bad for the customer and still good for a
 * machine's setting. One row a process of a job: how many it made, how many a Make Ready used (of that job or of
 * another on the same sheet and board), how many went to final scrap or to a job worker, and how many are there now.
 * Nothing is typed in here but Move to final scrap, for sheets nobody will use. The Job Sheet Preparation list's look
 */
export default function ReusableWaste() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayScrap = hasPermission("scrap_declare");
  const [tab, setTab] = useState("there");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [head, setHead] = useState({ counts: {}, totals: {}, reasons: [] });
  const [reload, setReload] = useState(0);
  const [move, setMove] = useState(null); // { row, quantity, reason }
  const loadHead = useCallback(() => {
    apiClient.get("/scrap/reusable?limit=1").then((res) => setHead({ counts: res?.data?.counts || {}, totals: res?.data?.totals || {}, reasons: res?.data?.reasons || [] })).catch(() => setHead({ counts: {}, totals: {}, reasons: [] }));
  }, []);
  useEffect(() => { loadHead(); }, [loadHead, reload]);
  const tabs = Object.fromEntries(Object.entries(REUSABLE_TABS).map(([k, t]) => [k, { ...t, label: head.counts[k] === undefined ? t.label : `${t.label} (${head.counts[k]})` }]));
  const style = { height: "1.5rem", fontSize: "0.75rem" };
  const why = head.reasons.find((r) => r.code === move?.reason);

  return (
    <Box data-testid="reusable-waste">
      <Helmet><title>Reusable Waste | Parthoffset</title></Helmet>
      <Flex gap={3} px={4} pt={3} pb={1} wrap="wrap" data-testid="reusable-totals">
        <FigureTile label="Reusable sheets there now" value={head.totals.there} testId="reusable-there" />
        <FigureTile label="Used in Make Ready, last 30 days" value={head.totals.usedLately} colour="#0BB783" />
        <FigureTile label="With job work" value={head.totals.atJobWork} colour="#8950FC" />
        <FigureTile label="Lying more than 30 days" value={head.totals.old} colour="#F64E60" />
      </Flex>
      <ListingLayout
        url="/scrap/reusable"
        searchFields={["woNumber"]}
        preFilters={tab === "all" ? undefined : { tab: { $in: [tab] } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        jobSheetStyle
        reload={reload}
        columns={[
          { name: "Sheet", value: "sizeWords", render: (r) => <b>{r.sizeWords || "-"}</b> },
          { name: "Board", value: "paperName", render: (r) => <Box as="span" display="inline-block" minW="120px" maxW="220px" whiteSpace="normal">{r.paperName || "-"}{r.gsm ? ` · ${n(r.gsm)} GSM` : ""}</Box> },
          { name: "From", value: "woNumber", render: (r) => <Link color="blue.500" fontWeight="semibold" onClick={() => navigate(`/admin/manufacturing/shop-floor/${r.woId}/${r.seq}`)}>{r.woNumber}</Link> },
          { name: "Process", value: "process", render: (r) => `${r.seq} ${r.process}` },
          { name: "Since", value: "since", render: (r) => (r.since ? formatDate(r.since) : "-") },
          { name: "Made", value: "made", render: (r) => n(r.made) },
          { name: "Used in Make Ready", value: "used", render: (r) => n(r.used) },
          { name: "To final scrap", value: "scrapped", render: (r) => n(r.scrapped) },
          { name: "With job work", value: "atJobWork", render: (r) => n(r.atJobWork) },
          { name: "There now", value: "there", render: (r) => <Tag size="sm" variant="solid" bg={r.there > 0 ? "#FFA800" : "#6c757d"} color="white" whiteSpace="nowrap" data-testid={`reusable-there-${r.woNumber}-${r.seq}`}>{n(Math.max(0, r.there))} {r.unit}</Tag> },
          { name: "Last used by", value: "lastUsedBy", render: (r) => r.lastUsedBy || "-" },
        ]}
        extraButtons={<StatusTabs tabs={tabs} tab={tab} onTab={setTab} testId="reusable-tabs" />}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        hideRowActionsCondition={(r) => !(r.there > 0)}
        renderExtraActions={(r) => (r.there > 0 ? (
          <Tooltip label="You do not have the right to declare scrap (scrap_declare)" isDisabled={mayScrap} shouldWrapChildren hasArrow>
            <CustomButton onClick={() => setMove({ row: r, quantity: String(r.there), reason: "" })} isDisabled={!mayScrap} style={style} data-testid={`reusable-scrap-${r.woNumber}-${r.seq}`}>Move to final scrap</CustomButton>
          </Tooltip>
        ) : null)}
        moduleName="reusableWaste"
      />
      <ReasonDialog
        isOpen={!!move}
        title={move ? `Move to final scrap: ${move.row.woNumber} ${move.row.process}` : ""}
        prompt={move ? `${n(move.row.there)} ${move.row.unit} are there. What is moved leaves the reusable waste and is declared by weight with the job's scrap.` : ""}
        placeholder={why?.needsNote ? "Say what is wrong" : "Note (optional)"}
        confirmLabel="Move to final scrap"
        colorScheme="blue"
        minLength={why?.needsNote ? 3 : 0}
        validate={() => (!(Number(move?.quantity) > 0) || !Number.isInteger(Number(move?.quantity)) ? "How many sheets? A whole number above 0" : Number(move.quantity) > move.row.there ? `Only ${n(move.row.there)} are there` : !move.reason ? "Why is it final scrap? Choose a reason" : "")}
        onClose={() => setMove(null)}
        onConfirm={async (note) => {
          await apiClient.post(`/scrap/reusable/${idOf(move.row)}/scrap`, { quantity: Number(move.quantity), reason: move.reason, note: note || null });
          setMove(null); setReload((x) => x + 1);
        }}
      >
        {move && (
          <SimpleGrid columns={2} spacing={2} mb={2}>
            <FormControl><CustomFormLabel>{`How many ${move.row.unit}`}</CustomFormLabel>
              <Input {...box} type="number" min={1} max={move.row.there} value={move.quantity} onChange={(e) => setMove((x) => ({ ...x, quantity: e.target.value }))} aria-label="How many" data-testid="reusable-move-quantity" /></FormControl>
            <FormControl><CustomFormLabel>Why</CustomFormLabel>
              <Select {...box} value={move.reason} onChange={(e) => setMove((x) => ({ ...x, reason: e.target.value }))} aria-label="Why" data-testid="reusable-move-reason">
                <option value="">Choose</option>
                {head.reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
              </Select></FormControl>
          </SimpleGrid>
        )}
      </ReasonDialog>
    </Box>
  );
}
