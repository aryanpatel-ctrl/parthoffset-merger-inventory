import { Box, Button, Text } from "@chakra-ui/react";
import { getErrorMessage } from "../../api/query/queryClient";

/**
 * What could not be read, said one way everywhere (backend/docs/erp-ui-analytics-plan.md section 4b): "Could not read
 * the machine." with the server's reason when there is one, and Try again when the caller can read it again. For a part
 * of a page or a dialog; a whole document that is not there is DocNotFound.
 *
 *   <LoadProblem what="the machine" error={error} onRetry={read} p={6} />
 */
export default function LoadProblem({ what, error, onRetry, testId = "load-problem", ...box }) {
  const reason = error ? getErrorMessage(error, "") : "";
  return (
    <Box role="alert" fontSize="sm" color="indicator.red.fg" data-testid={testId} {...box}>
      <Text as="span">{`Could not read ${what}.`}</Text>
      {reason && <Text as="span" color="fg.muted">{` ${reason}`}</Text>}
      {onRetry && <Button variant="link" size="sm" ml={2} onClick={onRetry}>Try again</Button>}
    </Box>
  );
}
