import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import { Box, Button, Flex, Grid, Select, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { ErpCard, ErpPageHead, IndicatorPill } from "../../../shared/erp";

// ERPNext's Workstation statuses on its Plant Floor: set by hand (Problem, Maintenance, Setup) or from its cards
// (Production while one runs, Idle while one is paused, Off otherwise; Problem while it is down)
const STATE = { Problem: ["Problem", "red"], Maintenance: ["Maintenance", "yellow"], Setup: ["Setup", "purple"], Production: ["Production", "orange"], Idle: ["Idle", "blue"], Off: ["Off", "gray"] };
const ORDER = ["Problem", "Maintenance", "Setup", "Production", "Idle", "Off"];
const idOf = (x) => x._id ?? x.id;
const when = (at) => (at ? new Date(at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
const span = (minutes) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`);

/** A link inside a row: a card, a job or a stop */
function Go({ to, children, testId }) {
  const navigate = useNavigate();
  return <Text as="button" type="button" fontSize="sm" fontWeight="medium" color="fg.link" textAlign="left" onClick={() => navigate(to)} data-testid={testId}>{children}</Text>;
}

/**
 * Manufacturing › Shop Floor › Machine Screen (owner 2026-11-17: the shop floor on one screen, by machine): each machine
 * with what it does now (the card it runs, its job, who runs it and for how long; or why it is stopped and since when),
 * what waits on it next, and Open screen (the operator's Start, Pause, Resume and Complete; F13). What needs a person is
 * first: stopped machines, then running, on hold, idle. Filtered by state and machine type. Read again every 30 seconds
 */
export default function MachineScreens() {
  const navigate = useNavigate();
  const [state, setState] = useState("all");
  const [type, setType] = useState("");
  const list = useQuery({ queryKey: ["shop-floor-machines"], queryFn: async () => (await apiClient.get("/machine-screen/floor"))?.data ?? { machines: [] }, refetchInterval: 30_000 });
  const machines = list.data?.machines ?? [];
  const counts = machines.reduce((t, m) => ({ ...t, [m.status]: (t[m.status] ?? 0) + 1 }), {});
  const types = [...new Set(machines.map((m) => m.type).filter(Boolean))].sort();
  const shown = machines.filter((m) => (state === "all" || m.status === state) && (!type || m.type === type))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  const waitingAll = machines.reduce((t, m) => t + (m.waiting ?? 0), 0);
  const cardPage = (opcId) => `/admin/manufacturing/operation-cards/${opcId}`;

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="machine-screens">
      <Helmet><title>Plant Floor | Parthoffset</title></Helmet>
      <ErpPageHead title="Plant Floor" subtitle={list.data ? `${ORDER.filter((k) => counts[k]).map((k) => `${counts[k]} ${STATE[k][0]}`).join(" · ")} · ${waitingAll} ${waitingAll === 1 ? "card waits" : "cards wait"}` : "Each machine: what it runs now and what is next"} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {list.isError && !machines.length && <LoadProblem what="the machines" error={list.error} onRetry={list.refetch} />}
        {list.isLoading && <Skeleton h="200px" />}
        {list.data && machines.length === 0 && <Text color="fg.subtle">No machine at the plant: add machines under Setup › Machines.</Text>}
        {machines.length > 0 && (
          <Flex gap={2} mb={4} wrap="wrap" align="center" data-testid="shop-floor-filters">
            {[["all", "All", machines.length], ...ORDER.filter((k) => counts[k]).map((k) => [k, STATE[k][0], counts[k] ?? 0])].map(([k, l, n]) => (
              <Button key={k} size="sm" variant={state === k ? "primary" : "secondary"} onClick={() => setState(k)} aria-pressed={state === k} data-testid={`shop-floor-state-${k}`}>{`${l} ${n}`}</Button>
            ))}
            {types.length > 1 && (
              <Select size="sm" w="12rem" ml={{ md: "auto" }} value={type} onChange={(e) => setType(e.target.value)} aria-label="Workstation Type">
                <option value="">Every Workstation Type</option>
                {types.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            )}
          </Flex>
        )}
        {machines.length > 0 && shown.length === 0 && <Text color="fg.subtle">No machine is like that now.</Text>}
        {shown.map((m) => {
          const [label, color] = STATE[m.status] ?? STATE.Off;
          return (
            <ErpCard key={idOf(m)} mb={3} p={0} testId={`machine-${m.name}`}>
              <Grid templateColumns={{ base: "1fr", lg: "16rem 1fr 1fr auto" }} gap={4} p={4} borderLeft="4px solid" borderLeftColor={`indicator.${color}.fg`} borderRadius="md" alignItems="start">
                <Box minW={0}>
                  <Text fontSize="md" fontWeight="semibold" color="fg.heading" noOfLines={1}>{m.name}</Text>
                  <Text fontSize="xs" color="fg.subtle" mb={2}>{m.type || "Machine"}</Text>
                  <span data-testid="floor-machine-state"><IndicatorPill label={label} color={color} /></span>
                </Box>
                <Box minW={0} data-testid="machine-now">
                  <Text fontSize="xs" color="fg.subtle" mb={1}>Now</Text>
                  {m.down && (
                    <Box mb={m.running ? 2 : 0}>
                      <Go to={`/admin/manufacturing/downtime/${m.down._id ?? m.down.id}`}>{`${m.down.number} · ${m.down.reason}`}</Go>
                      <Text fontSize="xs" color="indicator.red.fg">{`Down for ${span(m.down.minutes ?? 0)}, since ${when(m.down.since)}`}</Text>
                    </Box>
                  )}
                  {m.running && (
                    <Box>
                      <Go to={cardPage(m.running.opcId)} testId="machine-running-card">{`${m.running.number} · ${m.running.operation}`}</Go>
                      <Text fontSize="xs" color="fg.muted">{`${m.running.jobNumber} · running ${span(m.running.minutes)}${m.running.operator ? ` · ${m.running.operator}` : ""}`}</Text>
                    </Box>
                  )}
                  {m.paused && !m.running && <Go to={cardPage(m.paused.opcId)}>{`${m.paused.number} on hold`}</Go>}
                  {!m.down && !m.running && !m.paused && <Text fontSize="sm" color="fg.subtle">Nothing running</Text>}
                </Box>
                <Box minW={0} data-testid="machine-queue">
                  <Text fontSize="xs" color="fg.subtle" mb={1}>{`Waiting on it (${m.waiting ?? 0})`}</Text>
                  {(m.queue ?? []).length === 0 && <Text fontSize="sm" color="fg.subtle">No card waits</Text>}
                  {(m.queue ?? []).map((c) => (
                    <Box key={c.opcId} mb={1.5}>
                      <Go to={cardPage(c.opcId)}>{`${c.number} · ${c.operation}`}</Go>
                      <Text fontSize="xs" color="fg.muted">{`${c.jobNumber}${c.status === "on_hold" ? " · on hold" : c.status === "work_in_progress" ? " · in progress" : ""}${c.from ? ` · booked ${when(c.from)}` : ""}`}</Text>
                    </Box>
                  ))}
                  {(m.waiting ?? 0) > (m.queue ?? []).length && <Text fontSize="xs" color="fg.subtle">{`and ${m.waiting - m.queue.length} more`}</Text>}
                </Box>
                <Button size="sm" variant="primary" onClick={() => navigate(`/admin/manufacturing/machines/${idOf(m)}`)}>Open screen</Button>
              </Grid>
            </ErpCard>
          );
        })}
      </Box>
    </Box>
  );
}
