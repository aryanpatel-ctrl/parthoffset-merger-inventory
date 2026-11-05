/**
 * Jobs on Floor (manufacturing): every job on the manufacturing flow at the plant, the ones that want a decision first. The
 * band of figures is also the filter. A job opens on its own page, where it is released and planned. The list reads first;
 * what each open job waits for and what needs a planner's eye follows, so the page stays quick with many jobs.
 */
import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Box, Button, Flex, HStack, Icon, Input, InputGroup, InputLeftElement, Link, Skeleton, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import { FiAlertTriangle, FiCalendar, FiSearch } from "react-icons/fi";
import apiClient from "../../../api/client";
import { StatusIndicator } from "../../../shared/doc";
import { formatNumber } from "../../../shared/doc/format.js";
import StatTiles from "../components/StatTiles";
import { jobPath, stageOf, stepWords } from "../components/floorWords";

const clock = (at) => new Date(at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
const shortDay = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });
// In the list's narrow column "Ready" says it: the Next column says what to do
const listStage = (j) => { const s = stageOf(j.status, j.readiness); return j.readiness?.ready ? { ...s, label: "Ready" } : s; };
const inRow = (list) => (list.length > 1 ? `${list[0]} +${list.length - 1}` : list[0] ?? "-");
// What wants a decision comes first
const urgency = (j) => (j.warnings.length || j.steps.late ? 0 : j.readiness && !j.readiness.ready ? 1 : j.readiness?.ready ? 2 : j.status === "released" ? 3 : 4);

const PAGE = 100;
const FILTERS = {
  ready: (j) => j.status === "open" && j.readiness?.ready,
  waiting: (j) => j.status === "open" && j.readiness && !j.readiness.ready,
  released: (j) => j.status === "released",
  in_production: (j) => j.status === "in_production",
  produced: (j) => j.status === "produced",
  attention: (j) => j.warnings.length > 0,
  late: (j) => j.steps.late > 0,
};
const NOTHING = {
  ready: "No job is ready to release.", waiting: "No job is waiting.", released: "No job is released.", in_production: "No job is in production.",
  produced: "No job is produced and waiting to close.", complete: "No job is complete.", attention: "No job needs attention.", late: "No step is late.",
};

/** What this job needs next, in one line */
const NextUp = ({ job, checking }) => {
  if (job.status === "open") {
    if (checking) return <Text as="span" color="fg.subtle">Checking…</Text>;
    if (!job.readiness) return <Text as="span" color="fg.subtle">Not checked</Text>;
    if (job.readiness?.ready) return <Text as="span">Release it</Text>;
    const [first, ...more] = job.readiness?.waitingFor ?? [];
    if (!first) return "-";
    return (
      <Tooltip label={job.readiness.waitingFor.map((w) => `${w.label}: ${w.detail}`).join(" · ")} placement="top-start" openDelay={200}>
        <Text as="span" color="indicator.orange.fg">{first.label}{more.length ? ` +${more.length}` : ""}</Text>
      </Tooltip>
    );
  }
  if (!job.next) return "-";
  return <Text as="span">{stepWords(job.next)}</Text>;
};

const PlanBar = ({ steps }) => {
  if (!steps.total) return "-";
  const share = Math.round((steps.planned / steps.total) * 100);
  return (
    <HStack spacing={1} minW="70px">
      <Box flex="1" h="4px" bg="bg.muted" borderRadius="full" overflow="hidden"><Box h="100%" w={`${share}%`} bg="brand.500" /></Box>
      <Text fontSize="xs" whiteSpace="nowrap" sx={{ fontVariantNumeric: "tabular-nums" }}>{steps.planned}/{steps.total}</Text>
    </HStack>
  );
};

export default function JobsOnFloor() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") || "";
  const [typed, setTyped] = useState(params.get("q") || "");
  const [q, setQ] = useState(typed.trim());
  const [page, setPage] = useState(1);

  useEffect(() => {
    const t = setTimeout(() => { setQ(typed.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [typed]);

  const asked = q ? `&q=${encodeURIComponent(q)}` : "";
  const list = useQuery({
    queryKey: ["job-floor", q],
    queryFn: async () => (await apiClient.get(`/job-floor${q ? `?q=${encodeURIComponent(q)}` : ""}`))?.data ?? null,
    placeholderData: keepPreviousData,
    refetchInterval: 30000,
    refetchOnWindowFocus: "always",
  });
  const signals = useQuery({
    queryKey: ["job-floor-signals"],
    queryFn: async () => (await apiClient.get("/job-floor/signals"))?.data ?? null,
    refetchInterval: 60000,
    refetchOnWindowFocus: "always",
    retry: 1,
  });
  const finished = useQuery({
    queryKey: ["job-floor-finished", q, page],
    queryFn: async () => (await apiClient.get(`/job-floor?finished=true&limit=50&page=${page}${asked}`))?.data ?? null,
    enabled: view === "complete",
    placeholderData: keepPreviousData,
  });

  const jobs = useMemo(() => {
    const ready = new Map((signals.data?.readiness ?? []).map((r) => [r.cardId, r]));
    const flagged = new Map((signals.data?.attention ?? []).map((a) => [a.cardId, a.warnings]));
    return (list.data?.data ?? []).map((j) => ({ ...j, readiness: ready.get(j._id), warnings: flagged.get(j._id) ?? [] }));
  }, [list.data, signals.data]);

  const checking = signals.isLoading;
  // What could not be read is shown as unknown, never as a nought
  const unknown = signals.isError && !signals.data;
  const count = (key) => jobs.filter(FILTERS[key]).length;
  const known = (n) => (checking ? "…" : unknown ? "-" : n);
  const tiles = [
    { key: "ready", label: "Ready to release", value: known(count("ready")) },
    { key: "waiting", label: "Waiting", value: known(count("waiting")), tone: "warn" },
    { key: "released", label: "Released", value: count("released") },
    { key: "in_production", label: "In production", value: count("in_production") },
    { key: "produced", label: "Produced", value: count("produced") },
    { key: "complete", label: "Complete", value: list.data?.counts?.complete ?? 0 },
    { key: "attention", label: "Need attention", value: known(count("attention")), tone: "warn" },
    { key: "late", label: "Late", value: count("late"), tone: "alert" },
  ];
  const select = (key) => {
    const next = new URLSearchParams(params);
    if (key) next.set("view", key); else next.delete("view");
    setParams(next, { replace: true });
    setPage(1);
  };

  const shown = view === "complete"
    ? (finished.data?.data ?? []).map((j) => ({ ...j, warnings: [] }))
    : [...(FILTERS[view] ? jobs.filter(FILTERS[view]) : jobs)].sort((a, b) => urgency(a) - urgency(b));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const paging = view === "complete" ? finished.data?.pagination : { page, totalPages: pages, hasPrevPage: page > 1, hasNextPage: page < pages };
  const rows = view === "complete" ? shown : shown.slice((page - 1) * PAGE, page * PAGE);
  const beyond = (list.data?.pagination?.total ?? 0) - (list.data?.data?.length ?? 0);
  const failed = list.isError || (view === "complete" && finished.isError);

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <Text as="h1" fontSize="lg" fontWeight="semibold" color="fg.heading">Jobs on floor</Text>
        <HStack spacing={2}>
          <InputGroup size="sm" w={{ base: "180px", md: "260px" }}>
            <InputLeftElement h="28px" pointerEvents="none" color="fg.placeholder"><FiSearch /></InputLeftElement>
            <Input h="28px" aria-label="Search jobs" placeholder="Job, customer, product, SOB" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </InputGroup>
          <Button size="sm" variant="outline" leftIcon={<FiCalendar />} onClick={() => navigate("/admin/manufacturing/job-schedule")}>Job schedule</Button>
        </HStack>
      </Flex>

      <StatTiles tiles={tiles} active={view} onSelect={select} />
      {signals.dataUpdatedAt > 0 && <Text mt={-2} mb={2} fontSize="2xs" color="fg.subtle" textAlign="right" data-testid="floor-checked">Checked {clock(signals.dataUpdatedAt)}</Text>}

      {unknown && (
        <HStack mb={2} spacing={2} data-testid="floor-unknown">
          <Text fontSize="sm" color="indicator.red.fg">What the open jobs wait for could not be checked.</Text>
          <Button size="xs" variant="outline" onClick={() => signals.refetch()}>Try again</Button>
        </HStack>
      )}
      {beyond > 0 && <Text mb={2} fontSize="xs" color="indicator.orange.fg">Showing the latest {formatNumber(list.data.data.length)} jobs; {formatNumber(beyond)} older ones are not counted here. Search to find one.</Text>}
      {failed && (
        <HStack mb={2} spacing={2}>
          <Text fontSize="sm" color="indicator.red.fg">The jobs could not be read.</Text>
          <Button size="xs" variant="outline" onClick={() => { list.refetch(); finished.refetch(); }}>Try again</Button>
        </HStack>
      )}

      <Box overflowX="auto" border="1px solid" borderColor="border.default" borderRadius="md">
        <Table size="sm" data-testid="jobs-on-floor">
          <Thead position="sticky" top={0} zIndex={1}>
            <Tr>
              <Th w="24px" px={1} aria-label="Needs attention" />
              <Th>Job</Th><Th>Customer</Th><Th>Product</Th><Th isNumeric>Sheets</Th><Th isNumeric>Pieces</Th>
              <Th>Stage</Th><Th>Next</Th><Th>Machine</Th><Th>Day</Th><Th>Planned</Th>
            </Tr>
          </Thead>
          <Tbody>
            {list.isLoading && [0, 1, 2, 3, 4].map((i) => <Tr key={i}><Td colSpan={11}><Skeleton h="14px" /></Td></Tr>)}
            {!list.isLoading && rows.map((j) => {
              const alerts = [...(j.steps.late ? [`${j.steps.late} step${j.steps.late > 1 ? "s" : ""} past their day`] : []), ...j.warnings];
              return (
                <Tr key={j._id} data-testid="floor-job" cursor="pointer" _hover={{ bg: "bg.subtle" }} onClick={() => navigate(jobPath(j._id))}>
                  <Td px={1} textAlign="center">
                    {alerts.length > 0 && (
                      <Tooltip label={alerts.join(" · ")} placement="top-start">
                        <Box as="span" display="inline-flex" data-testid="floor-alert" aria-label={alerts.join(". ")}>
                          <Icon as={FiAlertTriangle} boxSize="14px" color={j.steps.late ? "indicator.red.fg" : "indicator.orange.fg"} />
                        </Box>
                      </Tooltip>
                    )}
                  </Td>
                  <Td whiteSpace="nowrap">
                    <Link as={RouterLink} to={jobPath(j._id)} fontWeight="medium" color="fg.heading" onClick={(e) => e.stopPropagation()}>{j.number}</Link>
                  </Td>
                  <Td maxW="140px" isTruncated title={j.customers.join(", ")}>{inRow(j.customers)}</Td>
                  <Td maxW="160px" isTruncated title={j.products.join(", ")}>{inRow(j.products)}</Td>
                  <Td isNumeric>{formatNumber(j.sheets)}</Td>
                  <Td isNumeric>{formatNumber(j.pieces)}</Td>
                  <Td><StatusIndicator indicator={listStage(j)} /></Td>
                  <Td whiteSpace="nowrap"><NextUp job={j} checking={checking} /></Td>
                  <Td maxW="110px" isTruncated title={j.next?.machine ?? j.press ?? ""}>{j.next?.machine ?? j.press ?? "-"}</Td>
                  <Td whiteSpace="nowrap">{j.next?.day ? shortDay(j.next.day) : "-"}</Td>
                  <Td><PlanBar steps={j.steps} /></Td>
                </Tr>
              );
            })}
            {!list.isLoading && !shown.length && (
              <Tr><Td colSpan={11} py={6} textAlign="center" color="fg.subtle" data-testid="floor-empty">
                {q ? `No job matches "${q}".` : unknown && ["ready", "waiting", "attention"].includes(view) ? "Not known: the check could not be read." : NOTHING[view] ?? "No jobs on the manufacturing flow yet."}
              </Td></Tr>
            )}
          </Tbody>
        </Table>
      </Box>

      {paging?.totalPages > 1 && (
        <HStack justify="flex-end" mt={2} spacing={2}>
          <Text fontSize="xs" color="fg.subtle">Page {paging.page} of {paging.totalPages}</Text>
          <Button size="xs" variant="outline" isDisabled={!paging.hasPrevPage} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button size="xs" variant="outline" isDisabled={!paging.hasNextPage} onClick={() => setPage(page + 1)}>Next</Button>
        </HStack>
      )}
    </Box>
  );
}
