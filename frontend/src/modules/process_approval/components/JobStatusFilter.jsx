import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Box, HStack, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { indicatorForStatus } from "../../../shared/doc/statusRegistry";

const STATUSES = ["open", "not_started", "in_process", "stopped", "completed", "closed", "cancelled"];
/** A Job Card status in words: the status registry's ("job"), the same as the Production Plan page's pill */
export const jobStatusLabel = (status) => indicatorForStatus("job", status)?.label ?? "Open";
const TABS = [["all", "All"], ...STATUSES.map((s) => [s, jobStatusLabel(s)])];
/**
 * Each status's colour in the old list look (owner 2026-11-18: as the ArtWork and Job Sheet lists' badges and tabs):
 * the list's badge and its tabs read this one map
 */
export const JOB_STATUS_COLOUR = { all: "#275B9B", open: "#DD6B20", not_started: "#3182CE", in_process: "#9857FF", stopped: "#E53E3E", completed: "#1BC5BD", closed: "#4A5568", cancelled: "#E53E3E" };
const COLOUR = JOB_STATUS_COLOUR;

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
    <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" data-testid="job-status-filter" flexWrap="wrap">
      {TABS.map(([key, label]) => {
        const on = tab === key;
        return (
          <Box
            key={key} as="button" type="button" aria-pressed={on} onClick={() => choose(key)} data-testid={`job-status-${key}`}
            h="22px" px={2.5} fontSize="11px" borderRadius="sm" whiteSpace="nowrap" bg={on ? "white" : "transparent"} boxShadow={on ? "xs" : "none"}
            color={on ? COLOUR[key] : "gray.600"} fontWeight="700" _hover={{ bg: on ? "white" : "gray.100" }}
          >
            {label}{count(key) !== "" && <Text as="span" fontSize="10px" fontWeight="600" opacity={0.7}> {count(key)}</Text>}
          </Box>
        );
      })}
    </HStack>
  );
}
