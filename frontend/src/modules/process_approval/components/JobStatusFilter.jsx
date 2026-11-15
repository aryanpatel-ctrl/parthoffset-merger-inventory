import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Box, HStack, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";

const TABS = [
  ["all", "All"], ["open", "Open"], ["not_started", "Not started"], ["in_process", "In process"], ["stopped", "Stopped"],
  ["completed", "Completed"], ["closed", "Closed"], ["cancelled", "Cancelled"],
];

/**
 * The one status filter of the Job Card lists: the flow's own statuses, each with how many jobs stand there. Kept in the
 * address, so Back and a refresh land on the same view. A list gives its category; the counts follow it.
 */
export const useJobStatus = (categoryId) => {
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const tab = TABS.some(([key]) => key === asked) ? asked : "all";
  const choose = useCallback((key) => {
    const next = new URLSearchParams(window.location.search);
    if (key === "all") next.delete("tab"); else next.set("tab", key);
    next.delete("page");
    setParams(next, { replace: true });
  }, [setParams]);
  const counts = useQuery({
    queryKey: ["job-card-status-counts", categoryId],
    queryFn: async () => (await apiClient.get(`/job-card-generate/status-counts${categoryId ? `?category=${categoryId}` : ""}`))?.data ?? null,
    refetchOnWindowFocus: "always",
  });
  // What the list asks: a cancelled card is the list's deleted view; All leaves cancelled ones out
  const preFilters = tab === "all" ? { status: 1 } : tab === "cancelled" ? { status: 2 } : { status: 1, jobCardStatus: tab };
  return { tab, choose, counts: counts.data, preFilters, listStatus: tab === "cancelled" ? "deleted" : "all" };
};

export default function JobStatusFilter({ filter }) {
  const { tab, choose, counts } = filter;
  const count = (key) => {
    if (!counts) return "";
    if (key === "all") return counts.total - (counts.byStatus?.cancelled ?? 0);
    return counts.byStatus?.[key] ?? 0;
  };
  return (
    <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="border.strong" data-testid="job-status-filter" flexWrap="wrap">
      {TABS.map(([key, label]) => {
        const on = tab === key;
        return (
          <Box
            key={key} as="button" type="button" aria-pressed={on} onClick={() => choose(key)} data-testid={`job-status-${key}`}
            h="22px" px={2} fontSize="xs" borderRadius="sm" whiteSpace="nowrap" bg={on ? "white" : "transparent"} boxShadow={on ? "xs" : "none"}
            color={on ? "fg.heading" : "fg.subtle"} fontWeight={on ? "semibold" : "normal"} _hover={{ bg: on ? "white" : "gray.100" }}
          >
            {label}{count(key) !== "" && <Text as="span" color="fg.subtle" fontWeight="normal"> {count(key)}</Text>}
          </Box>
        );
      })}
    </HStack>
  );
}
