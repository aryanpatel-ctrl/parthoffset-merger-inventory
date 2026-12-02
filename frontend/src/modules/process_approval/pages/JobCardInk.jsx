import { useEffect, useState } from "react";
import { Box, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import LoadProblem from "../../../shared/doc/LoadProblem";
import InkResult from "../../production/pages/JobSheetPreparation/InkResult";

/** The ink calculator's result on a Job Card, from its Job Sheet's PDFs and its own sheets: nothing shows when no PDF was read */
export default function JobCardInk({ jobCardId }) {
  const [plan, setPlan] = useState(null);
  const [failed, setFailed] = useState(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!jobCardId) return undefined;
    let live = true;
    apiClient.get(`/job-card-generate/${jobCardId}/ink`)
      .then((res) => { if (live) { setPlan(res?.data ?? null); setFailed(null); } })
      // Said, with Try again: a failed read is not "no PDF read"
      .catch((err) => { if (live) { setPlan(null); setFailed(err); } });
    return () => { live = false; };
  }, [jobCardId, tries]);

  if (failed) return <LoadProblem what="the ink calculator" error={failed} onRetry={() => setTries((n) => n + 1)} my={4} />;
  if (!plan) return null;
  return (
    <Box w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} my={4} data-testid="job-card-ink">
      <Text fontSize="sm" fontWeight="600" mb={1}>Ink calculator</Text>
      <InkResult plan={plan} />
    </Box>
  );
}
