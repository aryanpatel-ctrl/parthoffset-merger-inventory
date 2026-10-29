import { Button, Center, HStack, Text } from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import { docLoadProblem, humanizeServerMessage } from "./docNames.js";

/**
 * The page shown instead of a document page / edit form whose document is not there (unknown id, a malformed
 * id, an id of another document type), never an empty "New …" form that would save onto a missing id.
 *
 *   <DocNotFound name="Gate Entry" backTo="/admin/inventory/gate-entry" backLabel="Back to Gate Entries" error={query.error} />
 *
 * @param {string} name - the document's name in words ("Purchase Order")
 * @param {string} backTo - the list to go back to
 * @param {string} backLabel - the button's label (default "Back to list")
 * @param {Error} error - the load error (status 404 / 400 = not found; anything else = could not load)
 * @param {Function} onRetry - shows "Try again" for an error that is not a not-found
 */
export default function DocNotFound({ name = "Document", backTo, backLabel, error, onRetry }) {
  const navigate = useNavigate();
  const problem = docLoadProblem({ error, missing: !error }) || "notFound";
  const notFound = problem === "notFound";
  return (
    <Center minH="240px" flexDirection="column" gap={3} px={4} textAlign="center" data-doc-not-found>
      <Text as="h2" fontSize="md" fontWeight="medium" color="fg.heading">
        {notFound ? `${name} not found` : `Could not load the ${name}`}
      </Text>
      <Text fontSize="sm" color="fg.muted">
        {notFound
          ? error?.status === 400
            ? "The link is not valid: it does not point to any document."
            : "It may have been deleted, or the link points to another kind of document."
          : humanizeServerMessage(error?.data?.message || error?.message) || "Please try again."}
      </Text>
      <HStack spacing={2}>
        {!notFound && onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Try again</Button>}
        {backTo && (
          <Button size="sm" variant={notFound ? "primary" : "secondary"} onClick={() => navigate(backTo)}>
            {backLabel || "Back to list"}
          </Button>
        )}
      </HStack>
    </Center>
  );
}
