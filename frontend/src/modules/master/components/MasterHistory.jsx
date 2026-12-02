import { Box, Stack, Text } from "@chakra-ui/react";
import { formatDateTime } from "../../../shared/doc/format.js";

const valueWords = (field, v) => {
  if (v === null || v === undefined || v === "") return "-";
  if (field === "status") return Number(v) === 1 ? "Active" : "Inactive";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "-";
  if (typeof v === "object") return Object.entries(v).map(([k, x]) => `${k} ${x ?? "-"}`).join(", ");
  return String(v);
};

/**
 * A master record's change history (the list's View), newest first: who changed what, when, and why. `words` names the
 * fields ({ name: "Name" }); a field not named shows as it is kept
 */
export default function MasterHistory({ history, words = {}, empty = "No changes yet." }) {
  const list = [...(history || [])].reverse();
  const what = (h) => {
    if (h.action === "create") return "created it";
    return (h.changes || []).map((c) => `changed ${words[c.field] || c.field} from ${valueWords(c.field, c.from)} to ${valueWords(c.field, c.to)}`).join("; ") || "changed it";
  };
  return (
    <Box>
      <Text fontSize="sm" fontWeight="600" mb={2}>Change history</Text>
      {list.length ? (
        <Stack spacing={2}>
          {list.map((h, i) => (
            <Box key={i} borderLeft="2px solid" borderColor="gray.200" pl={3}>
              <Text fontSize="sm"><Text as="span" fontWeight="600">{h.by || "The platform"}</Text> {what(h)}</Text>
              <Text fontSize="xs" color="gray.500">{formatDateTime(h.at)}{h.reason ? ` · ${h.reason}` : ""}</Text>
            </Box>
          ))}
        </Stack>
      ) : <Text fontSize="sm" color="gray.500">{empty}</Text>}
    </Box>
  );
}
