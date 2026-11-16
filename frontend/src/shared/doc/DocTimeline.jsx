import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link as RouterLink } from "react-router-dom";
import { Box, Button, Flex, FormControl, FormLabel, HStack, Link, Skeleton, Switch, Text, Textarea, Tooltip, VStack } from "@chakra-ui/react";
import { FiCheck, FiEdit3, FiFileText, FiGitBranch, FiMail, FiMessageSquare, FiPaperclip, FiPlus, FiPrinter, FiX, FiZap } from "react-icons/fi";
import { apiClient } from "../../api/client";
import { getErrorMessage } from "../../api/query/queryClient";
import useCustomToast from "../../hooks/useCustomToast";
import { DOC_KEY } from "./useFlowDoc";
import { docPageOf } from "./docPages";
import { formatDateTime, timeAgo } from "./format.js";
import { ERP, erpButton } from "../erp/erpTokens";
import { entryWords, MAJOR_KINDS } from "./timelineWords.js";

const ICONS = {
  created: FiPlus, transition: FiGitBranch, cancel: FiX, update: FiEdit3, event: FiZap, print: FiPrinter,
  comment: FiMessageSquare, email: FiMail, whatsapp: FiMail, attachment: FiPaperclip, made: FiFileText,
};
const VISIBLE_STEP = 20;

/** A person's initials for the round mark (Frappe's avatar): "Aryan Patel" → "AP" */
const initials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";

/**
 * A document's timeline (Frappe: the form timeline under every document): a comment box on top, then newest first
 * who did what, in one sentence each: created it (from what), each step of its lifecycle, each save field by field and
 * line by line, events (an entry on a step, an inward, a print), messages sent, files attached and the documents made
 * from it; a reason or a comment as a card under its entry. "Show all activity" off keeps the steps and comments.
 * Data: GET /documents/:id/timeline (backend core/audit/timeline.service.ts), cached with the page's reads (DOC_KEY):
 * an action on the page reads it again.
 *
 * @param {string} docId - the document's id as the page has it
 * @param {boolean} canComment - false hides the comment box (a reader who may not comment)
 */
export default function DocTimeline({ docId, canComment = true, testId = "doc-timeline", commentsOnly = false }) {
  const queryClient = useQueryClient();
  const { showError } = useCustomToast();
  const [showAll, setShowAll] = useState(true);
  const [visible, setVisible] = useState(VISIBLE_STEP);
  const [open, setOpen] = useState({});
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(t);
  }, []);

  const path = `/documents/${docId}/timeline`;
  const query = useQuery({
    queryKey: [DOC_KEY, path],
    queryFn: ({ signal }) => apiClient.get(path, { signal }).then((res) => res?.data ?? []),
    enabled: !!docId,
    staleTime: 10_000,
    retry: false,
    meta: { silent: true },
  });
  const entries = useMemo(() => (query.data || []).filter((e) => showAll || MAJOR_KINDS.includes(e.kind)), [query.data, showAll]);
  const reload = () => queryClient.invalidateQueries({ queryKey: [DOC_KEY, path] });

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      await apiClient.post(`/documents/${docId}/comments`, { body });
      setDraft("");
      await reload();
    } catch (err) {
      showError("Comment not added", getErrorMessage(err, "Could not add the comment"));
    } finally {
      setSending(false);
    }
  };
  const remove = async (id) => {
    try {
      await apiClient.delete(`/documents/${docId}/comments/${id}`);
      await reload();
    } catch (err) {
      showError("Comment not removed", getErrorMessage(err, "Could not remove the comment"));
    }
  };

  const me = (() => { try { return JSON.parse(localStorage.getItem("admin_userData") || "null")?.name || ""; } catch { return ""; } })();
  const comments = entries.filter((e) => e.kind === "comment");
  const rest = entries.filter((e) => e.kind !== "comment");
  const line = (e) => {
    const words = entryWords(e, { expanded: !!open[e._id ?? e.id] });
    const to = words.link ? docPageOf(words.link.docType, words.link._id ?? words.link.id) : null;
    const key = e._id ?? e.id;
    return (
      <Flex key={key} gap="12px" align="flex-start" position="relative" pb="22px" data-testid={`${testId}-entry`} data-kind={e.kind}>
        <Box w="7px" h="7px" mt="7px" ml="12px" borderRadius="full" bg={ERP.faint} flexShrink={0} zIndex={1} />
        <Box flex="1" minW={0} pl="9px">
          <Text fontSize="14px" color={ERP.label} lineHeight="21px">
            <Text as="span" color={ERP.text}>{e.by?.name || "System"}</Text>
            {e.impersonatedBy && <Text as="span" color={ERP.light}>{` (by ${e.impersonatedBy})`}</Text>}
            {" "}{words.text}
            {words.link && <>{" "}{to ? <Link as={RouterLink} to={to} color={ERP.text} textDecoration="underline">{words.link.label}</Link> : <Text as="span" color={ERP.text}>{words.link.label}</Text>}</>}
            {words.more > 0 && <Button variant="link" size="xs" ml={1} color={ERP.light} onClick={() => setOpen((o) => ({ ...o, [key]: !o[key] }))}>{open[key] ? "less" : "show all"}</Button>}
            <Tooltip label={formatDateTime(e.at)} openDelay={300}><Text as="span" color={ERP.light}>{` · ${timeAgo(e.at, { now })}`}</Text></Tooltip>
          </Text>
          {e.reason && !["email", "whatsapp"].includes(e.kind) && (
            <Box mt="8px" px="12px" py="8px" bg={ERP.subtle} border="1px solid" borderColor={ERP.border} borderRadius={ERP.radius}>
              <Text fontSize="14px" color={ERP.text} whiteSpace="pre-wrap" wordBreak="break-word">{e.reason}</Text>
            </Box>
          )}
        </Box>
      </Flex>
    );
  };

  // ERPNext's form footer: Comments (the box, then each comment as a card), then Activity (a dotted line of entries)
  return (
    <Box px={{ base: 2, md: "36px" }} pt="24px" pb={commentsOnly ? "16px" : "20px"} fontFamily={ERP.font} data-testid={testId} data-print-hide="true">
      {canComment && (
        <Box mb={commentsOnly ? 0 : "28px"}>
          <Text as="h2" fontSize="16px" fontWeight={500} color={ERP.heading} mb="12px">Comments</Text>
          <Flex gap="15px" align="flex-start">
            <Flex w="32px" h="32px" flexShrink={0} align="center" justify="center" borderRadius="full" bg="#fff7d3" color="#ab6e05" fontSize="13px" fontWeight={500}>{initials(me)}</Flex>
            <Box flex="1">
              <Textarea size="sm" rows={draft ? 3 : 1} minH="34px" placeholder="Type a reply / comment" value={draft} maxLength={4000} aria-label="Add a comment" data-testid={`${testId}-comment`}
                bg={ERP.control} border="none" borderRadius={ERP.radius} fontSize="14px" color={ERP.text} _placeholder={{ color: ERP.light }} _focusVisible={{ bg: ERP.control, boxShadow: `0 0 0 2px ${ERP.border2}` }}
                onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") send(); }} />
              {draft.trim() && (
                <HStack justify="flex-end" mt="8px">
                  <Button {...erpButton("default")} onClick={() => setDraft("")} isDisabled={sending}>Discard</Button>
                  <Button {...erpButton("primary")} onClick={send} isLoading={sending} data-testid={`${testId}-comment-send`}>Comment</Button>
                </HStack>
              )}
            </Box>
          </Flex>
          {comments.map((c) => (
            <Flex key={c._id ?? c.id} gap="15px" mt="16px" align="flex-start" data-testid={`${testId}-entry`} data-kind="comment">
              <Tooltip label={c.by?.name || "System"} openDelay={300}>
                <Flex w="32px" h="32px" flexShrink={0} align="center" justify="center" borderRadius="full" bg={ERP.control} color={ERP.label} fontSize="13px" fontWeight={500}>{initials(c.by?.name)}</Flex>
              </Tooltip>
              <Box flex="1" border="1px solid" borderColor={ERP.border} borderRadius={ERP.radiusMd} px="12px" py="10px">
                <Text fontSize="13px" color={ERP.light} mb="4px">
                  <Text as="span" color={ERP.text} fontWeight={500}>{c.by?.name || "System"}</Text>
                  <Tooltip label={formatDateTime(c.at)} openDelay={300}><Text as="span">{` · ${timeAgo(c.at, { now })}`}</Text></Tooltip>
                  {c.mine && <Button variant="link" size="xs" ml={2} color={ERP.light} onClick={() => remove(c._id ?? c.id)} data-testid={`${testId}-comment-remove`}>Remove</Button>}
                </Text>
                <Text fontSize="14px" color={ERP.text} whiteSpace="pre-wrap" wordBreak="break-word">{c.text}</Text>
              </Box>
            </Flex>
          ))}
        </Box>
      )}
      {!commentsOnly && <>
      <Flex align="center" justify="space-between" mb="16px" gap={2}>
        <Text as="h2" fontSize="16px" fontWeight={500} color={ERP.heading}>Activity</Text>
        <FormControl display="flex" alignItems="center" w="auto">
          <FormLabel htmlFor={`timeline-all-${docId}`} mb={0} mr={2} fontSize="13px" color={ERP.light} fontWeight={420}>Show all activity</FormLabel>
          <Switch id={`timeline-all-${docId}`} size="sm" colorScheme="gray" isChecked={showAll} onChange={(e) => setShowAll(e.target.checked)} />
        </FormControl>
      </Flex>
      {query.isPending ? (
        <VStack align="stretch" spacing={3}><Skeleton h="14px" w="60%" /><Skeleton h="14px" w="40%" /></VStack>
      ) : query.isError ? (
        <Text fontSize="14px" color={ERP.light}>
          {getErrorMessage(query.error, "The activity could not be loaded")}{" "}
          <Button variant="link" size="sm" onClick={() => query.refetch()}>Try again</Button>
        </Text>
      ) : rest.length === 0 ? (
        <Text fontSize="14px" color={ERP.light}>No activity yet.</Text>
      ) : (
        <Box position="relative" sx={{ "&::before": { content: '""', position: "absolute", left: "15px", top: "10px", bottom: "22px", w: "1px", bg: ERP.border } }}>
          {rest.slice(0, visible).map(line)}
          {rest.length > visible && (
            <Button {...erpButton("default")} ml="40px" onClick={() => setVisible((v) => v + VISIBLE_STEP)}>Show more ({rest.length - visible})</Button>
          )}
        </Box>
      )}
      </>}
    </Box>
  );
}
