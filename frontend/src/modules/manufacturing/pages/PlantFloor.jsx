import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, Select, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpPageHead, IndicatorPill } from "../../../shared/erp";

// ERPNext's Plant Floor colours: running green, on hold (a card paused on it) blue, down red, idle gray
const STATE = { running: ["Running", "green"], paused: ["On hold", "blue"], down: ["Down", "red"], idle: ["Idle", "gray"] };
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/**
 * The Plant Floor (backend/docs/manufacturing-erp-flow.md F13; ERPNext: Plant Floor): every machine as a tile, what it
 * does now (running a card, on hold, down, idle) and its next booked card; a tile opens the machine's screen. Filtered
 * by state and machine type (ERPNext: the Plant Floor's filters). Read again every 30 seconds
 */
export default function PlantFloor() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [state, setState] = useState("all");
  const [type, setType] = useState("");
  const read = useCallback(() => {
    apiClient.get("/machine-screen/floor").then((res) => { setData(res.data); setFailed(false); }).catch((e) => setFailed(e || true));
  }, []);
  useEffect(() => {
    read();
    const t = setInterval(read, 30_000);
    return () => clearInterval(t);
  }, [read]);
  const counts = (data?.machines ?? []).reduce((t, m) => ({ ...t, [m.state]: (t[m.state] ?? 0) + 1 }), {});
  const types = [...new Set((data?.machines ?? []).map((m) => m.type).filter(Boolean))].sort();
  const shown = (data?.machines ?? []).filter((m) => (state === "all" || m.state === state) && (!type || m.type === type));

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="plant-floor">
      <Helmet><title>Plant Floor | Parthoffset</title></Helmet>
      <ErpPageHead title="Plant Floor" subtitle={data ? Object.entries(STATE).map(([k, [l]]) => `${counts[k] ?? 0} ${l.toLowerCase()}`).join(" · ") : "Each machine now"}
        more={[{ label: "Machine Planning", onClick: () => navigate("/admin/manufacturing/planning") }, { label: "Reload", onClick: read }]} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {failed && !data && <LoadProblem what="the machines" error={failed === true ? null : failed} onRetry={read} />}
        {!data && !failed && <Skeleton h="160px" />}
        {data && data.machines.length === 0 && <Text color="fg.subtle">No machine at the plant: add machines under Master › Machine.</Text>}
        {data && data.machines.length > 0 && (
          <Flex gap={2} mb={4} wrap="wrap" align="center" data-testid="floor-filters">
            {[["all", "All", data.machines.length], ...Object.entries(STATE).map(([k, [l]]) => [k, l, counts[k] ?? 0])].map(([k, l, n]) => (
              <Button key={k} size="sm" variant={state === k ? "primary" : "secondary"} onClick={() => setState(k)} aria-pressed={state === k}>{`${l} ${n}`}</Button>
            ))}
            {types.length > 1 && (
              <Select size="sm" w="12rem" ml={{ md: "auto" }} value={type} onChange={(e) => setType(e.target.value)} aria-label="Machine type">
                <option value="">Every machine type</option>
                {types.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            )}
          </Flex>
        )}
        {data && data.machines.length > 0 && shown.length === 0 && <Text color="fg.subtle">No machine is like that now.</Text>}
        <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr", lg: "repeat(4, 1fr)" }} gap={4}>
          {shown.map((m) => {
            const [label, color] = STATE[m.state];
            return (
              <Box key={m._id ?? m.id} as="button" type="button" textAlign="left" bg="bg.page" border="1px solid" borderColor="border.default" borderLeft="4px solid" borderLeftColor={`indicator.${color}.fg`}
                borderRadius="md" p={4} onClick={() => navigate(`/admin/manufacturing/machines/${m._id ?? m.id}`)} data-testid={`floor-${m._id ?? m.id}`} _hover={{ boxShadow: "sm" }}>
                <Text fontSize="md" fontWeight="semibold" color="fg.heading" noOfLines={1}>{m.name}</Text>
                <Box my={2}><IndicatorPill label={label} color={color} /></Box>
                {m.running && <Text fontSize="sm" color="fg.muted">{`${m.running.number} · ${m.running.jobNumber} · ${m.running.operation} · ${m.running.minutes} min${m.running.operator ? ` · ${m.running.operator}` : ""}`}</Text>}
                {m.down && <Text fontSize="sm" color="indicator.red.fg">{`${m.down.reason} since ${when(m.down.since)}`}</Text>}
                {m.paused && !m.running && <Text fontSize="sm" color="fg.muted">{`${m.paused.number} on hold`}</Text>}
                <Text fontSize="xs" color="fg.subtle" mt={2}>{m.next ? `Next: ${m.next.number} · ${m.next.jobNumber} · ${when(m.next.from)}` : "Nothing booked next"}</Text>
              </Box>
            );
          })}
        </Grid>
      </Box>
    </Box>
  );
}
