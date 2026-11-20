import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Flex, Grid, Skeleton, Text } from "@chakra-ui/react";
import LoadProblem from "../../../shared/doc/LoadProblem";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpPageHead } from "../../../shared/erp";
import { jobId, jobPage, useBoard } from "./useBoard";

/** The stages in the order of the work, each with its colour, what waits there and its next step */
const STAGES = [
  { key: "to_submit", label: "To submit", color: "orange", hint: "Job Cards not yet in production" },
  { key: "waiting_material", label: "Waiting for material", color: "blue", hint: "Submitted: the store sends its material" },
  { key: "on_floor", label: "On the floor", color: "yellow", hint: "Its steps are being run" },
  { key: "to_finish", label: "To finish", color: "green", hint: "Every step done: receive its pieces" },
  { key: "qc", label: "Quality check", color: "purple", hint: "Received pieces wait for their check" },
  { key: "to_close", label: "To close", color: "gray", hint: "Done: leftovers to send back" },
];

/**
 * Manufacturing › Home (owner 2026-11-17; the ERPNext flow's stages on one page): every job that needs something, in the
 * column of where it stands (owner 2026-11-17: no buttons here; each step is done on its own page). A card opens its job.
 * A job done with nothing left is not here
 */
export default function ManufacturingHome() {
  const navigate = useNavigate();
  const { jobs, counts, loading, failed, reload } = useBoard();

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="manufacturing-home">
      <Helmet><title>Manufacturing | Parthoffset</title></Helmet>
      <ErpPageHead title="Manufacturing" subtitle="Every job by where it stands" />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {failed && !jobs.length && <LoadProblem what="the jobs" error={failed === true ? null : failed} onRetry={reload} />}
        {loading && <Skeleton h="240px" />}
        {!loading && !failed && (
          <Grid templateColumns={{ base: "1fr", md: "repeat(3, 1fr)", xl: "repeat(6, 1fr)" }} gap={3} alignItems="start">
            {STAGES.map((stage, i) => {
              const here = jobs.filter((j) => j.stage === stage.key);
              return (
                <Box key={stage.key} bg="bg.page" border="1px solid" borderColor="border.default" borderTop="3px solid" borderTopColor={`indicator.${stage.color}.fg`} borderRadius="md" data-testid={`stage-${stage.key}`}>
                  <Box px={3} py={2} borderBottom="1px solid" borderColor="border.default">
                    <Flex justify="space-between" align="baseline">
                      <Text fontSize="sm" fontWeight="semibold" color="fg.heading">{`${i + 1}. ${stage.label}`}</Text>
                      <Text fontSize="lg" fontWeight="semibold" color="fg.heading" data-testid={`stage-count-${stage.key}`}>{counts[stage.key] ?? 0}</Text>
                    </Flex>
                    <Text fontSize="xs" color="fg.subtle">{stage.hint}</Text>
                  </Box>
                  <Box p={2}>
                    {here.length === 0 && <Text fontSize="xs" color="fg.subtle" px={1} py={2}>Nothing here</Text>}
                    {here.map((j) => (
                      <Box key={jobId(j)} as="button" type="button" w="100%" textAlign="left" border="1px solid" borderColor="border.default" borderRadius="md" p={2} mb={2} bg="bg.subtle"
                        _hover={{ borderColor: "fg.link" }} onClick={() => navigate(jobPage(j))} aria-label={`Open ${j.number}`} data-testid={`board-job-${j.number}`}>
                        <Text fontSize="sm" fontWeight="semibold" color="fg.link">{j.number}</Text>
                        <Text fontSize="xs" color="fg.muted" noOfLines={1}>{j.customers.join(", ")}</Text>
                        <Text fontSize="xs" color="fg.subtle" noOfLines={1}>{`${j.products.join(", ")} · ${formatNumber(j.pieces)} pcs`}</Text>
                        <Text fontSize="xs" color={j.status === "stopped" ? "indicator.red.fg" : "fg.muted"} mt={1}>{j.note}</Text>
                      </Box>
                    ))}
                  </Box>
                </Box>
              );
            })}
          </Grid>
        )}
      </Box>
    </Box>
  );
}
