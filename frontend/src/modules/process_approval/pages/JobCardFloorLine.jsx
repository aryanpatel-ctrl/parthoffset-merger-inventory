import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Flex, Link, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { StatusIndicator } from "../../../shared/doc";
import { jobPath, stageOf } from "../../manufacturing/components/floorWords";

/**
 * A job on the manufacturing flow runs in Manufacturing, not here: one line says where it stands and opens it there. A card
 * on the classic flow shows nothing.
 */
export default function JobCardFloorLine({ jobCardId }) {
  const [check, setCheck] = useState(null);

  useEffect(() => {
    if (!jobCardId) return;
    apiClient.get(`/job-card-generate/${jobCardId}/ready-check`).then((res) => setCheck(res?.data ?? null), () => setCheck(null));
  }, [jobCardId]);

  if (!check || check.status === "cancelled") return null;
  const { label, color } = stageOf(check.status, check.status === "open" ? { ready: !check.blocks?.length } : null);
  return (
    <Flex w="100%" align="center" gap={2} my={3} data-testid="job-card-floor-line">
      <Text fontSize="sm" color="fg.subtle">Manufacturing</Text>
      <StatusIndicator indicator={{ label, color }} />
      <Link as={RouterLink} to={jobPath(jobCardId)} fontSize="sm" textDecoration="underline">Open in Manufacturing</Link>
    </Flex>
  );
}
