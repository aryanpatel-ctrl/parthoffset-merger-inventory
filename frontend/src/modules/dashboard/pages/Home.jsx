/**
 * The home page (owner 2026-11-09: at a glance, clarity over complexity, action-oriented; SAP Fiori launchpad tiles,
 * Dynamics 365 workspace tiles): what needs attention now, one card per kind of waiting work, each a count under the
 * right that sees it (GET /dashboard/home), opening the list it counts. Red: something is late or stuck. Orange: it
 * waits for someone here. Blue: it waits for someone outside (a client, a vendor). Cards with nothing in them are listed
 * quietly under "Nothing waiting". The release check of open jobs (the slow part) comes a moment later.
 */
import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, Heading, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";

const TONE_ORDER = { red: 0, orange: 1, blue: 2, green: 3 };
const GROUP_ORDER = ["Sales", "Planning", "Store", "Purchase", "Quality", "Dispatch"];
const number = (n) => new Intl.NumberFormat("en-IN").format(n);

const greeting = () => {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};
const todayWords = () => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }).format(new Date());

/** Open a card's list: Jobs on Floor takes its view in the address, the other lists their tab as page state */
const openCard = (navigate, card) => {
  if (!card.tab) return navigate(card.path);
  if (card.path.startsWith("/admin/manufacturing/jobs")) return navigate(`${card.path}?view=${encodeURIComponent(card.tab)}`);
  return navigate(card.path, { state: { activeTab: card.tab } });
};

/** One card: the count large, what it is, and what to do */
// Waiting work in amber, so red stands out for what is late or stuck (the theme's orange reads almost red)
const SHOWN_AS = { red: "red", orange: "yellow", blue: "blue", green: "green" };

function AttentionCard({ card, onOpen, pending = false }) {
  const c = SHOWN_AS[card.tone] || "gray";
  return (
    <Box
      as="button"
      type="button"
      onClick={onOpen}
      textAlign="left"
      w="100%"
      bg="bg.page"
      border="1px solid"
      borderColor="border.default"
      borderLeftWidth="4px"
      borderLeftColor={`indicator.${c}.fg`}
      borderRadius="md"
      px={4}
      py={3}
      _hover={{ bg: "bg.subtle", borderColor: "border.strong", borderLeftColor: `indicator.${c}.fg` }}
      _focusVisible={{ outline: "2px solid", outlineColor: "blue.400", outlineOffset: "2px" }}
      data-testid={`home-card-${card.key}`}
      aria-label={`${card.title}: ${pending ? "checking" : card.count}`}
    >
      <Flex align="baseline" gap={3}>
        <Text fontSize="2xl" fontWeight="semibold" color={`indicator.${c}.fg`} lineHeight="1.1" minW="2ch">{pending ? "…" : number(card.count)}</Text>
        <Box minW={0}>
          <Text fontSize="sm" fontWeight="semibold" color="fg.heading" noOfLines={1}>{card.title}</Text>
          <Text fontSize="xs" color="fg.subtle" noOfLines={2}>{card.hint}</Text>
        </Box>
      </Flex>
    </Box>
  );
}

export default function Home() {
  const navigate = useNavigate();
  const { user } = useUser();
  const { hasPermission } = usePermission();
  const [showClear, setShowClear] = useState(false);
  const releaser = hasPermission("jobcardgenerate_read");

  const home = useQuery({
    queryKey: ["dashboard-home"],
    queryFn: async () => (await apiClient.get("/dashboard/home"))?.data ?? null,
    refetchInterval: 60000,
    refetchOnWindowFocus: true,
  });
  // Every open job's release check (slower): ready to release, or what it still waits for
  const signals = useQuery({
    // The same key as Jobs on Floor's (no plant chosen): one read shared by both pages
    queryKey: ["job-floor-signals", ""],
    queryFn: async () => (await apiClient.get("/job-floor/signals"))?.data ?? null,
    enabled: releaser,
    staleTime: 60000,
    retry: 1,
  });

  const release = useMemo(() => {
    const rows = signals.data?.readiness ?? [];
    const ready = rows.filter((r) => r.ready).length;
    const blocked = rows.filter((r) => !r.ready);
    // What stops them most: "Paper reserved" on 3 jobs …
    const reasons = new Map();
    for (const r of blocked) for (const w of r.waitingFor ?? []) reasons.set(w.label, (reasons.get(w.label) ?? 0) + 1);
    const top = [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([label, n]) => `${label} (${n})`).join(", ");
    return [
      { key: "jobsReady", group: "Planning", tone: "green", title: "Jobs ready to release", hint: "Everything held and made: release them to the floor", count: ready, path: "/admin/manufacturing/jobs", tab: "ready" },
      { key: "jobsBlocked", group: "Planning", tone: "red", title: "Jobs blocked at release", hint: top ? `Waiting for: ${top}` : "Each waits for its material, plate or plan", count: blocked.length, path: "/admin/manufacturing/jobs", tab: "waiting" },
    ];
  }, [signals.data]);

  const cards = useMemo(() => {
    const list = (home.data?.cards ?? []).filter((c) => c.key !== "jobsNotReleased" || !releaser || signals.isError);
    return releaser && !signals.isError ? [...list, ...release] : list;
  }, [home.data, release, releaser, signals.isError]);
  const waiting = cards
    .filter((c) => c.count > 0 || (signals.isLoading && c.key.startsWith("jobs") && release.some((r) => r.key === c.key)))
    .sort((a, b) => (TONE_ORDER[a.tone] - TONE_ORDER[b.tone]) || (GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)));
  const clear = cards.filter((c) => c.count === 0 && !(signals.isLoading && release.some((r) => r.key === c.key)));
  const late = waiting.filter((c) => c.tone === "red").length;

  return (
    <Box px={{ base: 3, md: 6 }} py={{ base: 4, md: 6 }} maxW="1200px" data-testid="home">
      <Helmet><title>Home | Parthoffset</title></Helmet>
      <Flex justify="space-between" align={{ base: "start", md: "end" }} direction={{ base: "column", md: "row" }} gap={1} mb={5}>
        <Box>
          <Heading as="h1" size="md" color="fg.heading" fontWeight="semibold">{`${greeting()}${user?.name ? `, ${String(user.name).split(" ")[0]}` : ""}`}</Heading>
          <Text fontSize="sm" color="fg.subtle">{todayWords()}</Text>
        </Box>
        {home.data && (
          <Text fontSize="sm" color={late ? "indicator.red.fg" : "fg.subtle"} data-testid="home-summary">
            {waiting.length === 0 ? "Nothing is waiting for you" : `${waiting.length} ${waiting.length === 1 ? "thing needs" : "things need"} attention${late ? `, ${late} late or stuck` : ""}`}
          </Text>
        )}
      </Flex>

      {home.isLoading && <Text fontSize="sm" color="fg.subtle">Reading what is waiting…</Text>}
      {home.isError && (
        <Flex gap={3} align="center" fontSize="sm" color="indicator.red.fg">
          <Text>Could not read what is waiting.</Text>
          <Button size="xs" variant="outline" onClick={() => home.refetch()}>Try again</Button>
        </Flex>
      )}

      {home.data && (
        <>
          <Heading as="h2" size="xs" color="fg.muted" fontWeight="semibold" textTransform="none" mb={2}>Needs attention</Heading>
          {waiting.length === 0 ? (
            <Box border="1px solid" borderColor="border.default" borderRadius="md" px={4} py={5} bg="bg.subtle">
              <Text fontSize="sm" color="fg.muted">All clear. Nothing is waiting in the work you look after.</Text>
            </Box>
          ) : (
            <Grid templateColumns={{ base: "1fr", sm: "repeat(2, 1fr)", lg: "repeat(3, 1fr)" }} gap={3} data-testid="home-attention">
              {waiting.map((c) => (
                <AttentionCard key={c.key} card={c} pending={signals.isLoading && release.some((r) => r.key === c.key)} onOpen={() => openCard(navigate, c)} />
              ))}
            </Grid>
          )}

          {clear.length > 0 && (
            <Box mt={6}>
              <Button variant="link" size="sm" color="fg.subtle" fontWeight="normal" onClick={() => setShowClear((v) => !v)} aria-expanded={showClear}>
                {`Nothing waiting (${clear.length}) ${showClear ? "▴" : "▾"}`}
              </Button>
              {showClear && (
                <Flex wrap="wrap" gap={2} mt={2} data-testid="home-clear">
                  {clear.map((c) => (
                    <Button key={c.key} size="xs" variant="ghost" fontWeight="normal" color="fg.subtle" onClick={() => openCard(navigate, c)}>{c.title}</Button>
                  ))}
                </Flex>
              )}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
