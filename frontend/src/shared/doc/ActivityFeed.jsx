import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { Box, Button, Flex, FormControl, FormLabel, HStack, Link, Skeleton, Switch, Text, Tooltip, VStack } from "@chakra-ui/react";
import { FiCheck, FiFileText, FiGitBranch, FiPlus, FiRepeat, FiSend, FiX } from "react-icons/fi";
import { apiClient } from "../../api/client";
import { STALE } from "../../api/query/queryClient";
import { formatDateTime, timeAgo } from "./format.js";
import { useErpLook } from "./docLook";
import { ERP } from "../erp/erpTokens";
import { viewUrlOf } from "../../modules/inventory/utils/docLifecycle";

// Workflow events keep an icon; everything else (field changes, edits) gets a dot
const ICONS = {
  created: FiPlus,
  submitted: FiSend,
  resubmitted: FiRepeat,
  approved: FiCheck,
  rejected: FiX,
  cancelled: FiX,
  rfq: FiFileText,
};
const SAME_SAVE_MS = 10 * 1000;
const MAX_CHANGES = 3;
const VISIBLE_STEP = 20;

// A linked document opens its own page (every inventory doctype has one)
const linkPath = (type, id) => (type && id ? viewUrlOf(type, id) : null);

const unwrap = (res) => res?.data?.entries || res?.entries || [];
const NONE = [];

/** "Approved" -> "approved" after the actor's name (sentence, not a badge) */
const asVerb = (text) => (/^[A-Z][a-z]/.test(text || "") ? text.charAt(0).toLowerCase() + text.slice(1) : text || "");

/** Entry text with the linked document's number as a link ("raised VRFQ-0004") */
const withLink = (text, link, to) => {
  if (!link || !to) return text;
  const at = text.indexOf(link.label);
  const anchor = <Link as={RouterLink} to={to} color="fg.default" textDecoration="underline">{link.label}</Link>;
  if (at === -1) return <>{text} {anchor}</>;
  return <>{text.slice(0, at)}{anchor}{text.slice(at + link.label.length)}</>;
};

/**
 * Field changes by the same person in one save become one entry (at most 3 changes listed, then "and N more"),
 * like Frappe's version timeline. Entries are newest first.
 */
export const groupEntries = (entries) => {
  const out = [];
  entries.forEach((e) => {
    const prev = out[out.length - 1];
    if (
      e.type === "field_change" && prev?.type === "field_change"
      && (prev.actor?.id || null) === (e.actor?.id || null)
      && Math.abs(new Date(prev.at) - new Date(e.at)) <= SAME_SAVE_MS
    ) {
      prev.changes.push(e.change);
      return;
    }
    out.push(e.type === "field_change" ? { ...e, changes: [e.change] } : e);
  });
  return out;
};

const Value = ({ children }) => <Text as="span" color="fg.default">{children}</Text>;

const changeText = (changes = []) => {
  const parts = changes.slice(0, MAX_CHANGES).map((c, i) => {
    const lead = i === 0 ? "" : i === changes.length - 1 || i === MAX_CHANGES - 1 ? " and " : ", ";
    if (c?.from && c?.to) return <span key={i}>{lead}{c.label} from <Value>{c.from}</Value> to <Value>{c.to}</Value></span>;
    if (c?.to) return <span key={i}>{lead}{c.label} to <Value>{c.to}</Value></span>;
    return <span key={i}>{lead}{c?.label}</span>;
  });
  const more = changes.length - MAX_CHANGES;
  const first = changes[0];
  const verb = first?.from && first?.to ? "changed the value of " : first?.to ? "set " : first?.from ? "cleared " : "updated ";
  return <>{verb}{parts}{more > 0 ? ` and ${more} more` : ""}</>;
};

/**
 * Activity of a document (UI standard §3.9): heading, "Show all activity" switch (off = workflow events only),
 * entries newest first, each one sentence and ONE relative time (absolute time in the tooltip); comments
 * (approval comment, rejection / cancel reason) as a bordered card under their entry.
 * Data: GET /inventory/activity/:docType/:id (same endpoint as ActivityTimeline).
 *
 * @param {string} docType - "mr" | "rfq" | "po" | "pr" | "grn" | "issue" | "adjustment" | "debitNote"
 * @param {string} docId
 * @param {Array} queryKey - cache key; use one under the document's key (e.g. [...qk.inventory.mr.detail(id), "activity"])
 *                           so every change to the document refreshes it
 * @param {Array<string>} hideTypes - entry types left out (the side panel already shows created / last edited)
 */
export default function ActivityFeed({ docType, docId, queryKey, hideTypes = NONE }) {
  const erp = useErpLook();
  const [showAll, setShowAll] = useState(true);
  const [visible, setVisible] = useState(VISIBLE_STEP);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(t);
  }, []);

  const query = useQuery({
    queryKey: queryKey || ["activity", docType, docId],
    queryFn: ({ signal }) => apiClient.get(`/inventory/activity/${docType}/${docId}`, { signal }).then(unwrap),
    enabled: !!docType && !!docId,
    staleTime: STALE.doc,
    meta: { silent: true },
  });

  const entries = useMemo(() => {
    const list = (query.data || []).filter((e) => !hideTypes.includes(e.type) && (showAll || e.kind !== "minor"));
    return groupEntries(list);
  }, [query.data, hideTypes, showAll]);

  return (
    // The ERPNext look: its form footer's Activity (16px head, a dotted line of entries, 14px text), the same entries
    <Box px={erp ? { base: 2, md: "36px" } : { base: 2, md: 4 }} pt={erp ? "8px" : 4} pb={4} borderTop={erp ? "none" : "1px solid"} borderColor="border.default" fontFamily={erp ? ERP.font : undefined} data-print-hide="true">
      <Flex align="center" justify="space-between" mb={erp ? "16px" : 3} gap={2}>
        <Text as="h2" fontSize={erp ? "16px" : "lg"} fontWeight={500} color={erp ? ERP.heading : "fg.heading"}>Activity</Text>
        <FormControl display="flex" alignItems="center" w="auto">
          <FormLabel htmlFor={`activity-all-${docId}`} mb={0} mr={2}>Show all activity</FormLabel>
          <Switch id={`activity-all-${docId}`} size="sm" colorScheme={erp ? "gray" : undefined} isChecked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        </FormControl>
      </Flex>

      {query.isPending ? (
        <VStack align="stretch" spacing={3}>
          <Skeleton h="14px" w="60%" />
          <Skeleton h="14px" w="40%" />
        </VStack>
      ) : query.isError ? (
        <Text fontSize="sm" color="fg.subtle">
          Activity could not be loaded.{" "}
          <Button variant="link" size="sm" onClick={() => query.refetch()}>Retry</Button>
        </Text>
      ) : entries.length === 0 ? (
        <Text fontSize="sm" color="fg.subtle">No activity yet.</Text>
      ) : (
        <VStack align="stretch" spacing={3} position="relative" sx={{ "&::before": { content: '""', position: "absolute", left: "11px", top: "12px", bottom: "12px", w: "1px", bg: "border.default" } }}>
          {entries.slice(0, visible).map((e) => {
            const Icon = ICONS[e.type];
            const linkTo = e.link && linkPath(e.link.type, e.link.id);
            return (
              <Flex key={e.id} gap={3} align="flex-start">
                <Flex w="24px" minW="24px" h="24px" align="center" justify="center" borderRadius="full" bg={erp ? "transparent" : Icon ? "bg.muted" : "bg.page"} color="fg.muted" position="relative" zIndex={1}>
                  {erp ? <Box w="7px" h="7px" borderRadius="full" bg={ERP.faint} /> : Icon ? <Box as={Icon} boxSize="12px" /> : e.workflow ? <Box as={FiGitBranch} boxSize="12px" /> : <Box w="6px" h="6px" borderRadius="full" bg="gray.400" />}
                </Flex>
                <Box flex="1" minW={0} pt="2px">
                  <Text fontSize={erp ? "14px" : "sm"} color={erp ? ERP.label : "fg.muted"} lineHeight={erp ? "21px" : "short"}>
                    <Text as="span" color={erp ? ERP.text : "fg.default"} fontWeight={erp ? 420 : "medium"}>{e.actor?.name || "Someone"}</Text>{" "}
                    {e.type === "field_change" ? changeText(e.changes) : withLink(asVerb(e.text), e.link, linkTo)}
                    {e.at && (
                      <Tooltip label={formatDateTime(e.at)} openDelay={300}>
                        <Text as="span" color="fg.subtle"> · {timeAgo(e.at, { now })}</Text>
                      </Tooltip>
                    )}
                  </Text>
                  {e.comment && (
                    <Box mt={erp ? "6px" : 1} px={erp ? "10px" : 3} py={erp ? "6px" : 2} border={erp ? "none" : "1px solid"} borderColor="border.default" borderRadius={erp ? ERP.radius : "md"} bg={erp ? ERP.subtle : "bg.page"} maxW={erp ? "720px" : undefined}>
                      <Text fontSize={erp ? "13px" : "sm"} color={erp ? ERP.label : "fg.default"} whiteSpace="pre-wrap" wordBreak="break-word">{e.comment}</Text>
                    </Box>
                  )}
                </Box>
              </Flex>
            );
          })}
          {entries.length > visible && (
            <HStack>
              <Button size="xs" variant="secondary" onClick={() => setVisible((v) => v + VISIBLE_STEP)}>
                Show more ({entries.length - visible})
              </Button>
            </HStack>
          )}
        </VStack>
      )}
    </Box>
  );
}
