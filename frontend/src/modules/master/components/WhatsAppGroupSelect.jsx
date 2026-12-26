import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Text } from "@chakra-ui/react";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import { whatsappWebService } from "../../../api/services/whatsappWeb.service";

/**
 * The "WhatsApp Group" of the Supplier and Vendor forms: the groups of the connected WhatsApp number by name; choosing
 * one keeps its id (saved with the form). The kept group still shows when WhatsApp is not connected or the list cannot
 * be read, and the reason is said under the box.
 */
const listOf = (res) => (Array.isArray(res?.data) ? res.data : []);

export default function WhatsAppGroupSelect({ value, onChange, isReadOnly = false, hint }) {
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState("");
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = listOf(await whatsappWebService.groups());
      if (!alive.current) return;
      setGroups(list);
      setProblem("");
    } catch (error) {
      if (alive.current) setProblem(error?.message || "The WhatsApp groups could not be loaded");
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    load();
    return () => { alive.current = false; };
  }, [load]);

  // Two groups of one name are told apart by the end of their ids
  const counts = groups.reduce((m, g) => m.set(g.name, (m.get(g.name) || 0) + 1), new Map());
  const labelOf = (g) => (counts.get(g.name) > 1 ? `${g.name} (…${g.id.split("@")[0].slice(-4)})` : g.name);
  const kept = value && !groups.some((g) => g.id === value) ? value : "";

  return (
    // A list that failed (WhatsApp connected only now) is read again when the box is next opened
    <Box onPointerDownCapture={() => { if (problem && !loading && !isReadOnly) load(); }}>
      <CustomSelect
        aria-label="WhatsApp Group"
        placeholder="Select WhatsApp group"
        value={value || ""}
        isReadOnly={isReadOnly}
        isDisabled={isReadOnly}
        isSearchable
        isLoading={loading}
        noOptionsMessage={problem ? "Groups not available" : "This number is in no group"}
        onChange={(e) => onChange(e.target.value)}
        style={{ height: "1.5rem", fontSize: "0.75rem" }}
      >
        {kept && <option value={kept}>{`Saved group (…${kept.split("@")[0].slice(-4)})`}</option>}
        {groups.map((g) => <option key={g.id} value={g.id}>{labelOf(g)}</option>)}
      </CustomSelect>
      <Text fontSize="10px" color="gray.500" mt={0.5} data-testid="wa-group-hint">
        {!isReadOnly && problem ? problem : hint}
      </Text>
    </Box>
  );
}
