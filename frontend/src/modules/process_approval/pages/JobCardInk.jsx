import { useEffect, useState } from "react";
import { Box, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import InkResult from "../../production/pages/JobSheetPreparation/InkResult";

/** The ink calculator's result on a Job Card, from its Job Sheet's PDFs and its own sheets: nothing shows when no PDF was read */
export default function JobCardInk({ jobCardId }) {
  const [plan, setPlan] = useState(null);

  useEffect(() => {
    if (!jobCardId) return undefined;
    let live = true;
    apiClient.get(`/job-card-generate/${jobCardId}/ink`)
      .then((res) => { if (live) setPlan(res?.data ?? null); })
      .catch(() => { if (live) setPlan(null); });
    return () => { live = false; };
  }, [jobCardId]);

  if (!plan) return null;
  return (
    <Box w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} my={4} data-testid="job-card-ink">
      <Text fontSize="sm" fontWeight="600" mb={1}>Ink calculator</Text>
      <InkResult plan={plan} />
    </Box>
  );
}
