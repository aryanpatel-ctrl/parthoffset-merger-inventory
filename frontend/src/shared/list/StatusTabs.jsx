/**
 * The one status tab strip of every list (owner 2026-11-18: one look): one framed strip of tabs, each with its count.
 * A tab's colour is its status's colour in the status registry (shared/doc/statusRegistry: the same colour as the
 * document page's pill), never guessed from its words.
 *
 *   tabs      [{ key, label, count?, status?, tone?, color?, fill?, countColor?, testId? }]
 *             status: the registry state of `docType` the tab shows (its colour); tone: a registry colour name
 *             (orange, green…) for a tab that is no single status (Overdue, All); color: any colour (a theme token);
 *             fill: the chosen tab's background in the "pill" look (e.g. a gradient), else its colour
 *   value     the chosen tab's key; onChange(key)
 *   look      "light" (default: the chosen tab white, its words in its colour, the others grey; the ArtWork list)
 *             "filled" (the chosen tab filled in its colour, the others in their colour; the Job Sheet Preparation list)
 *             "pill" (a round white strip, the chosen tab filled, white words, the others grey; the Emboss / Foils
 *             approval lists and their reports)
 *   asTabs    a tablist of tabs (aria-selected) instead of a group of buttons (aria-pressed)
 *   countStyle "brackets" (default: "Label (n)") or "plain" ("Label n", the number apart)
 *
 *   <StatusTabs label="MR status" docType="mr" value={activeView} onChange={changeView}
 *     tabs={MR_VIEWS.map((v) => ({ key: v.key, label: v.label, status: v.status, count: stats?.[v.count] }))} />
 */
import { Button, HStack, Text } from "@chakra-ui/react";
import { registryOf } from "../doc/statusRegistry";
import { formatNumber } from "../doc/format.js";

/** The solid colour of each registry colour (the list tabs and badges), so a list says a status as its page's pill does */
// The Art Work list's colours (owner 2026-12-21: every status as Art Work's): Pending #FFA800, Approved #1BC5BD,
// Approval Pending #9857FF, Rejected #E53E3E, Complete #0073e9, the rest #6c757d
export const TONE_COLOURS = { gray: "#6c757d", orange: "#FFA800", yellow: "#FFA800", blue: "#0073e9", green: "#1BC5BD", teal: "#1BC5BD", red: "#E53E3E", purple: "#9857FF", cyan: "#00B5D8" };
const DEFAULT_COLOUR = "#275B9B";

/** A tab's colour: its own, else its tone's, else its status's in the registry, else the list blue */
export const tabColourOf = (tab, docType) => {
  if (tab.color) return tab.color;
  const tone = tab.tone || (tab.status && registryOf(docType)?.states?.[tab.status]?.color);
  return TONE_COLOURS[tone] || DEFAULT_COLOUR;
};

export default function StatusTabs({ tabs, value, onChange, docType, label, testId, look = "light", asTabs = false, countStyle = "brackets", showCounts = false, ...rest }) {
  const filled = look === "filled";
  const pill = look === "pill";
  const frame = pill
    ? { bg: "white", p: "3px", borderRadius: "full", borderColor: "#E2E8F0", h: "34px", w: { base: "100%", md: "auto" } }
    : { bg: "gray.50", p: "2px", borderRadius: "md", borderColor: "#4C585B" };
  const shape = pill
    ? { h: "100%", px: { base: 3, md: 5 }, fontSize: "xs", fontWeight: "600", borderRadius: "full" }
    : { h: "22px", px: 2.5, fontSize: "11px", fontWeight: "700", borderRadius: "sm" };
  return (
    <HStack
      spacing={0} border="1px solid" flexWrap="wrap" minW={0} {...frame}
      role={asTabs ? "tablist" : "group"} aria-label={label} data-testid={testId} {...rest}
    >
      {tabs.map((t) => {
        const on = value === t.key;
        const colour = tabColourOf(t, docType);
        // The SOB / Art Work tabs carry no counts (owner 2026-12-21: every list the same); the other looks keep theirs
        const hasCount = !(look === "light" && !showCounts) && t.count !== undefined && t.count !== null;
        const colours = pill
          ? { bg: on ? t.fill || colour : "transparent", color: on ? "white" : "#4A5568", _hover: on ? { bg: t.fill || colour } : { color: "#2D3748", bg: "#F7FAFC" } }
          : filled
          ? { bg: on ? colour : "transparent", color: on ? "white" : colour, _hover: { bg: on ? colour : "gray.100" } }
          : { bg: on ? "white" : "transparent", color: on ? colour : "gray.600", _hover: { bg: on ? "white" : "gray.100" } };
        return (
          <Button
            key={t.key} type="button" size="xs" variant="ghost" onClick={() => onChange(t.key)} data-testid={t.testId}
            // The count stays on the button when it is not shown (the light look), for checks and tools
            data-count={t.count ?? undefined}
            {...(asTabs ? { role: "tab", "aria-selected": on } : { "aria-pressed": on })}
            whiteSpace="nowrap" flexShrink={0} {...shape}
            boxShadow={on && !pill ? "xs" : "none"} {...colours}
          >
            {t.label}
            {hasCount && (countStyle === "plain"
              ? <Text as="span" ml={1.5} fontSize="2xs" color={on ? "inherit" : t.countColor || "fg.subtle"} opacity={0.85}>{typeof t.count === "number" ? formatNumber(t.count) : t.count}</Text>
              : <Text as="span" fontSize="10px" fontWeight="600" opacity={0.75}>{` (${t.count})`}</Text>)}
          </Button>
        );
      })}
    </HStack>
  );
}
