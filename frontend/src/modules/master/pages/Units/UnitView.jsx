import { useEffect, useState } from "react";
import { Box, SimpleGrid, Spinner, Stack, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { formatDateTime } from "../../../../shared/doc/format.js";

const PATH = "/inventory/units";

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children || "-"}</Text>
  </Box>
);

const FIELD_WORDS = { code: "Code", label: "Name on forms", decimals: "Decimals", aliases: "Other spellings", itemTypes: "Offered for", status: "Status" };
const valueWords = (field, v) => {
  if (v === null || v === undefined || v === "") return "-";
  if (field === "status") return Number(v) === 1 ? "Active" : "Inactive";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "-";
  return String(v);
};
const what = (h) => {
  if (h.action === "create") return "created it";
  return (h.changes || []).map((c) => `changed ${FIELD_WORDS[c.field] || c.field} from ${valueWords(c.field, c.from)} to ${valueWords(c.field, c.to)}`).join("; ") || "changed it";
};

/**
 * One unit of measure, read only (the list's View): what the list shows and its change history, newest first (who
 * changed what, when, and why)
 */
export default function UnitView({ id }) {
  const [unit, setUnit] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    setUnit(null);
    setError(null);
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setUnit(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || err.message || "Could not open the unit"); });
    return () => { live = false; };
  }, [id]);

  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!unit) return <Spinner size="sm" />;
  const history = [...(unit.history || [])].reverse();
  return (
    <Stack spacing={5} data-testid="unit-view">
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Field label="Code">{unit.code}</Field>
        <Field label="Name on forms">{unit.label}</Field>
        <Field label="Decimals">{unit.decimals === 0 ? "Whole numbers only" : `Up to ${unit.decimals}`}</Field>
        <Field label="Unit Status">{unit.status === 1 ? "Active" : "Inactive"}</Field>
        <Field label="Other spellings">{(unit.aliases || []).join(", ")}</Field>
        <Field label="Offered for">{(unit.itemTypes || []).length ? unit.itemTypes.join(", ") : "Other items only"}</Field>
      </SimpleGrid>
      {unit.standing && <Text fontSize="xs" color="gray.600">The platform's own figures are in this unit: it stays active and keeps its decimals.</Text>}
      <Box>
        <Text fontSize="sm" fontWeight="600" mb={2}>Change history</Text>
        {history.length ? (
          <Stack spacing={2}>
            {history.map((h, i) => (
              <Box key={i} borderLeft="2px solid" borderColor="gray.200" pl={3}>
                <Text fontSize="sm"><Text as="span" fontWeight="600">{h.by || "The platform"}</Text> {what(h)}</Text>
                <Text fontSize="xs" color="gray.500">{formatDateTime(h.at)}{h.reason ? ` · ${h.reason}` : ""}</Text>
              </Box>
            ))}
          </Stack>
        ) : <Text fontSize="sm" color="gray.500">No changes yet: the unit is as the company started with it.</Text>}
      </Box>
    </Stack>
  );
}
