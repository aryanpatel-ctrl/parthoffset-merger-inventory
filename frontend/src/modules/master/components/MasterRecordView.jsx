import { useEffect, useState } from "react";
import { Box, SimpleGrid, Spinner, Stack, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import MasterHistory from "./MasterHistory";

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children === 0 ? "0" : children || "-"}</Text>
  </Box>
);

/**
 * A master record read only (a Job Sheet style list's View): `fields(row)` the [label, value] pairs shown, `below(row)`
 * anything under them (a child table), then its change history in `words`. Made per page: makeRecordView({ path, … })
 */
export const makeRecordView = ({ path, noun, fields, below, words = {}, testId }) => {
  function RecordView({ id }) {
    const [row, setRow] = useState(null);
    const [error, setError] = useState(null);
    useEffect(() => {
      let live = true;
      setRow(null);
      setError(null);
      apiClient.get(`${path}/${id}`)
        .then((res) => { if (live) setRow(res.data); })
        .catch((err) => { if (live) setError(err.response?.data?.message || err.message || `Could not open the ${noun}`); });
      return () => { live = false; };
    }, [id]);
    if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
    if (!row) return <Spinner size="sm" />;
    return (
      <Stack spacing={5} data-testid={testId}>
        <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
          {fields(row).map(([label, value]) => <Field key={label} label={label}>{value}</Field>)}
        </SimpleGrid>
        {below ? below(row) : null}
        <MasterHistory history={row.history} words={words} />
      </Stack>
    );
  }
  return RecordView;
};
