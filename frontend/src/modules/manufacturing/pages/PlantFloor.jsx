import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Grid, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { ErpPageHead, IndicatorPill } from "../../../shared/erp";

const STATE = { running: ["Running", "green"], paused: ["Paused", "yellow"], down: ["Down", "red"], idle: ["Idle", "gray"] };
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

/**
 * The Plant Floor (backend/docs/manufacturing-erp-flow.md F13; ERPNext: Plant Floor): every machine as a tile, what it
 * does now (running a card, paused, down, idle) and its next booked card; a tile opens the machine's screen. Read again
 * every 30 seconds
 */
export default function PlantFloor() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const read = useCallback(() => {
    apiClient.get("/machine-screen/floor").then((res) => { setData(res.data); setFailed(false); }).catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    read();
    const t = setInterval(read, 30_000);
    return () => clearInterval(t);
  }, [read]);
  const counts = (data?.machines ?? []).reduce((t, m) => ({ ...t, [m.state]: (t[m.state] ?? 0) + 1 }), {});

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="plant-floor">
      <Helmet><title>Plant Floor | Parthoffset</title></Helmet>
      <ErpPageHead title="Plant Floor" subtitle={data ? Object.entries(STATE).map(([k, [l]]) => `${counts[k] ?? 0} ${l.toLowerCase()}`).join(" · ") : "Each machine now"}
        more={[{ label: "Machine Planning", onClick: () => navigate("/admin/manufacturing/planning") }, { label: "Reload", onClick: read }]} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {failed && !data && <Text color="indicator.red.fg">Could not read the machines.</Text>}
        {!data && !failed && <Skeleton h="160px" />}
        {data && data.machines.length === 0 && <Text color="fg.subtle">No machine at the plant.</Text>}
        <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr", lg: "repeat(4, 1fr)" }} gap={4}>
          {(data?.machines ?? []).map((m) => {
            const [label, color] = STATE[m.state];
            return (
              <Box key={m._id ?? m.id} as="button" type="button" textAlign="left" bg="bg.page" border="1px solid" borderColor="border.default" borderLeft="4px solid" borderLeftColor={`indicator.${color}.fg`}
                borderRadius="md" p={4} onClick={() => navigate(`/admin/manufacturing/machines/${m._id ?? m.id}`)} data-testid={`floor-${m._id ?? m.id}`} _hover={{ boxShadow: "sm" }}>
                <Text fontSize="md" fontWeight="semibold" color="fg.heading" noOfLines={1}>{m.name}</Text>
                <Box my={2}><IndicatorPill label={label} color={color} /></Box>
                {m.running && <Text fontSize="sm" color="fg.muted">{`${m.running.number} · ${m.running.jobNumber} · ${m.running.operation} · ${m.running.minutes} min${m.running.operator ? ` · ${m.running.operator}` : ""}`}</Text>}
                {m.down && <Text fontSize="sm" color="indicator.red.fg">{`${m.down.reason} since ${when(m.down.since)}`}</Text>}
                {m.paused && !m.running && <Text fontSize="sm" color="fg.muted">{`${m.paused.number} paused`}</Text>}
                <Text fontSize="xs" color="fg.subtle" mt={2}>{m.next ? `Next: ${m.next.number} · ${m.next.jobNumber} · ${when(m.next.from)}` : "Nothing booked next"}</Text>
              </Box>
            );
          })}
        </Grid>
      </Box>
    </Box>
  );
}
