/**
 * The home page (owner 2026-11-09: at a glance, clarity over complexity, action-oriented; SAP Fiori launchpad tiles,
 * Dynamics 365 workspace tiles): what needs attention now, one card per kind of waiting work, each a count under the
 * right that sees it (GET /dashboard/home), opening the list it counts. Red: something is late or stuck. Orange: it
 * waits for someone here. Blue: it waits for someone outside (a client, a vendor). Cards with nothing in them are listed
 * quietly under "Nothing waiting".
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Helmet } from "react-helmet";
import { Box, Button, Flex, Grid, Heading, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { useUser } from "../../../Admin/context/UserContext";
import { companyTimeZone } from "../../../utils/companyTime";
import OverviewDashboard from "../components/OverviewDashboard";

const TONE_ORDER = { red: 0, orange: 1, blue: 2, green: 3 };
const GROUP_ORDER = ["Sales", "Planning", "Production", "Store", "Purchase", "Quality", "Dispatch"];
const number = (n) => new Intl.NumberFormat("en-IN").format(n);

const greeting = () => {
  const h = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: companyTimeZone() }).format(new Date()));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
};
const todayWords = () => new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: companyTimeZone() }).format(new Date());

/** Open a card's list, its tab as page state */
const openCard = (navigate, card) => (card.tab ? navigate(card.path, { state: { activeTab: card.tab } }) : navigate(card.path));

/** One card: the count large, what it is, and what to do */
// Waiting work in amber, so red stands out for what is late or stuck (the theme's orange reads almost red)
const SHOWN_AS = { red: "red", orange: "yellow", blue: "blue", green: "green" };

function AttentionCard({ card, onOpen }) {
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
      aria-label={`${card.title}: ${card.count}`}
    >
      <Flex align="baseline" gap={3}>
        <Text fontSize="2xl" fontWeight="semibold" color={`indicator.${c}.fg`} lineHeight="1.1" minW="2ch">{number(card.count)}</Text>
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
  const [showClear, setShowClear] = useState(false);

  const home = useQuery({
    queryKey: ["dashboard-home"],
    queryFn: async () => (await apiClient.get("/dashboard/home"))?.data ?? null,
    refetchInterval: 60000,
    refetchOnWindowFocus: true,
  });
  const cards = home.data?.cards ?? [];
  const waiting = cards
    .filter((c) => c.count > 0)
    .sort((a, b) => (TONE_ORDER[a.tone] - TONE_ORDER[b.tone]) || (GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group)));
  const clear = cards.filter((c) => c.count === 0);
  const late = waiting.filter((c) => c.tone === "red").length;

  return (
    <Box px={{ base: 3, md: 6 }} py={{ base: 4, md: 6 }} maxW="1600px" data-testid="home">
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
                <AttentionCard key={c.key} card={c} onOpen={() => openCard(navigate, c)} />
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

      {/* The dashboard of the current app's first menu item (owner 2026-12-03): its figures and charts, under the cards */}
      <Box mt={8} data-testid="home-dashboard">
        <Heading as="h2" size="xs" color="fg.muted" fontWeight="semibold" mb={2}>Dashboard</Heading>
        <OverviewDashboard />
      </Box>
    </Box>
  );
}
