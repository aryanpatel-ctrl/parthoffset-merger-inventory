/**
 * What the order flow's display pages share (SAP: the document flow and the change documents of a document's display):
 *   useDocTrail(id): the document, where it came from and what was made from it, and who changed what (GET /documents/:id/trail)
 *   FlowPath: Customer PO → Order → SOB → ArtWork → Job Sheet → Gang Job → Job Card, each with its number, status and link
 *   ChangeHistory: who changed what, when and why, newest first, in words
 *   metaOf: the side panel's lines: who made it and when, the last change
 */
import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { Box, Flex, Link, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { FiChevronRight } from "react-icons/fi";
import apiClient from "../../../api/client";
import { formatDate, formatDateTime } from "../../../shared/doc/format.js";
import { DOC_KEY } from "../../../shared/doc/useFlowDoc";

/** The flow's steps, in order: each document type, its name and its page */
export const FLOW_STEPS = [
  { type: "CPO", name: "Customer PO", page: () => "/admin/customer-pos" },
  { type: "OR", name: "Order", page: (id) => `/admin/order-received/view/${id}` },
  { type: "SOB", name: "SOB", page: (id) => `/admin/sales-order-booking/view/${id}` },
  { type: "AW", name: "ArtWork", page: (id) => `/admin/art-work/view/${id}` },
  { type: "JS", name: "Job Sheet", page: (id) => `/admin/job-sheet-preparation/view/${id}` },
  { type: "GJ", name: "Gang Job", page: (id) => `/admin/gang-jobs/view/${id}` },
  { type: "JC", name: "Job Card", page: (id) => `/admin/job-card-generate/view/${id}` },
  // A product's own Job Card under a ganged print run: shown, its page is the print run's
  { type: "PJC", name: "Product card", page: null },
];

/** A status in words: approval_pending → Approval pending */
export const statusWords = (status) => {
  const s = String(status || "").replace(/_/g, " ");
  return s ? s[0].toUpperCase() + s.slice(1) : "";
};

/** Cached with the page's other reads (useFlowDoc's key), so an action on the page reads it again with them */
export const useDocTrail = (id) => {
  const query = useQuery({
    queryKey: [DOC_KEY, `/documents/${id}/trail`],
    enabled: !!id,
    staleTime: 10_000,
    retry: false,
    queryFn: async () => {
      try {
        return (await apiClient.get(`/documents/${id}/trail`))?.data ?? null;
      } catch {
        // Not a reader of its history: the page still shows the document
        return { document: null, flow: [], history: [] };
      }
    },
  });
  return { trail: query.data ?? null, reload: query.refetch };
};

/**
 * The document's place in the order flow: every step with the documents of it in this flow (this one in bold, not a
 * link), a step with none yet in grey. One line, wrapping on a small screen
 */
export function FlowPath({ trail, current }) {
  if (!trail) return null;
  const here = trail.document;
  // Each document once, at its nearest place; cancelled ones left out; of each kind only the nearest (this order's own
  // product card, not the other products' on the same print run)
  const nearest = new Map();
  for (const d of [...(here ? [{ ...here, depth: 0 }] : []), ...(trail.flow || [])]) {
    if (d.status === "cancelled") continue;
    const had = nearest.get(d._id);
    if (!had || Math.abs(d.depth) < Math.abs(had.depth)) nearest.set(d._id, d);
  }
  const all = [...nearest.values()];
  const closest = (type) => Math.min(...all.filter((d) => d.docType === type).map((d) => Math.abs(d.depth)));
  const docs = all.filter((d) => Math.abs(d.depth) === closest(d.docType));
  return (
    <Flex as="ol" listStyleType="none" px={{ base: 2, md: 4 }} py={2} gap={1} wrap="wrap" align="center" data-testid="flow-path" aria-label="Order flow">
      {FLOW_STEPS.map((step, i) => {
        const mine = docs.filter((d) => d.docType === step.type);
        const isHere = step.type === current;
        // A product card shows only where there is one
        if (step.type === "PJC" && !mine.length) return null;
        return (
          <Flex as="li" key={step.type} align="center" gap={1}>
            {i > 0 && <Box as={FiChevronRight} boxSize="12px" color="fg.placeholder" />}
            <Text fontSize="xs" color={mine.length ? "fg.muted" : "fg.placeholder"}>{step.name}</Text>
            {!mine.length && <Text fontSize="xs" color="fg.placeholder">—</Text>}
            {mine.slice(0, 4).map((d) => (
              (d.depth === 0 && isHere) || !step.page
                ? <Text key={d._id} fontSize="xs" fontWeight={d.depth === 0 ? "semibold" : "normal"} color={d.depth === 0 ? "fg.heading" : "fg.muted"} aria-current={d.depth === 0 ? "page" : undefined}>{d.label || d.number}</Text>
                : (
                  <Link key={d._id} as={RouterLink} to={step.page(d._id)} fontSize="xs" color="blue.600" title={statusWords(d.status)}>
                    {d.label || d.number}
                  </Link>
                )
            ))}
            {mine.length > 4 && <Text fontSize="xs" color="fg.muted">{`+${mine.length - 4}`}</Text>}
          </Flex>
        );
      })}
    </Flex>
  );
}

const ACTION = { create: "Made", update: "Changed", transition: "Moved", delete: "Deleted" };
const fieldWords = (f) => String(f || "").replace(/Id$/, "").replace(/([A-Z])/g, " $1").replace(/_/g, " ").trim().toLowerCase();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-/i;
const valueWords = (v) => {
  if (v === null || v === undefined || v === "") return "empty";
  if (typeof v === "string") return UUID.test(v) ? "another one" : v.length > 60 ? `${v.slice(0, 60)}…` : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return "changed";
};
const isRef = (v) => typeof v === "string" && UUID.test(v);
const changeWords = (c) => {
  if (c?.field === "status") return `${statusWords(c.from) || "new"} → ${statusWords(c.to)}`;
  // A linked record (a paper type, a client …): set, changed or cleared, not its id
  if (isRef(c?.from) || isRef(c?.to)) return `${fieldWords(c?.field)} ${c?.from == null || c?.from === "" ? "set" : c?.to == null || c?.to === "" ? "cleared" : "changed"}`;
  return `${fieldWords(c?.field)}: ${valueWords(c?.from)} → ${valueWords(c?.to)}`;
};
// What making it set is said by "Made"; its own fields need no list
const changesOf = (h) => (h.action === "create" ? [] : h.changes || []);

/** One change in words (the history table's What), for a timeline: "Moved: status open → not started" */
export const historyWords = (h) => `${ACTION[h.action] || statusWords(h.action)}${changesOf(h).length ? `: ${changesOf(h).slice(0, 4).map(changeWords).join("; ")}${changesOf(h).length > 4 ? ` (+${changesOf(h).length - 4} more)` : ""}` : ""}`;

/** Who changed what, when and why, newest first */
export function ChangeHistory({ trail }) {
  const rows = [...(trail?.history || [])].reverse();
  if (!rows.length) return <Text fontSize="sm" color="fg.muted" px={{ base: 2, md: 4 }} py={3}>No change recorded yet.</Text>;
  return (
    <Box overflowX="auto" px={{ base: 2, md: 4 }} py={2}>
      <Table size="sm" data-testid="change-history">
        <Thead><Tr><Th>When</Th><Th>Who</Th><Th>What</Th><Th>Why</Th></Tr></Thead>
        <Tbody>
          {rows.map((h, i) => (
            <Tr key={`${h.at}-${i}`}>
              <Td whiteSpace="nowrap" fontSize="xs">{formatDateTime(h.at)}</Td>
              <Td fontSize="xs">{h.by || "System"}</Td>
              <Td fontSize="xs">{`${ACTION[h.action] || statusWords(h.action)}${changesOf(h).length ? `: ${changesOf(h).slice(0, 4).map(changeWords).join("; ")}${changesOf(h).length > 4 ? ` (+${changesOf(h).length - 4} more)` : ""}` : ""}`}</Td>
              <Td fontSize="xs">{h.reason || ""}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}

/** The side panel's lines: who made it and when, the last change */
export const metaOf = (trail, made) => {
  const history = trail?.history || [];
  const first = history[0];
  const last = history.length > 1 ? history[history.length - 1] : null;
  return [
    { key: "made", text: `Made by ${made?.by || first?.by || "System"}`, at: made?.at || first?.at },
    ...(last ? [{ key: "last", text: `Last changed by ${last.by || "System"}`, at: last.at }] : []),
  ];
};

export { formatDate };
