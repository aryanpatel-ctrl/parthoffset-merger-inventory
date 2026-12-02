import { useEffect, useRef, useState } from "react";
import { HStack, Input, Select } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { rowsOf } from "../../../api/rows";

/**
 * A master picked by searching the server (products, clients, suppliers, items run into thousands): the words typed are
 * searched (`url` takes ?search=…&limit=20, or `searchParam` names its own word), the matches listed to choose from; the
 * chosen one stays listed by `valueLabel`. `labelOf(row)` names a row; onChange(id, row) gets the row chosen
 */
export default function SearchSelect({ url, searchParam = "search", labelOf, value, valueLabel, onChange, placeholder = "Type to search", isDisabled, ariaLabel, testId }) {
  const [term, setTerm] = useState("");
  const [rows, setRows] = useState([]);
  const latest = useRef("");
  useEffect(() => {
    if (!url) { setRows([]); return undefined; }
    latest.current = term;
    const t = setTimeout(() => {
      const sep = url.includes("?") ? "&" : "?";
      apiClient.get(`${url}${sep}${searchParam}=${encodeURIComponent(term)}&limit=20`)
        .then((res) => { if (latest.current === term) setRows(rowsOf(res)); })
        .catch(() => { if (latest.current === term) setRows([]); });
    }, 300);
    return () => clearTimeout(t);
  }, [url, term, searchParam]);
  const listed = value && !rows.some((r) => r._id === value) ? [{ _id: value, __label: valueLabel || "The one chosen" }, ...rows] : rows;
  return (
    <HStack spacing={2} data-testid={testId}>
      <Input size="sm" w="40%" placeholder={placeholder} aria-label={`${ariaLabel || "Search"} search`} value={term} isDisabled={isDisabled} onChange={(e) => setTerm(e.target.value)} />
      <Select size="sm" flex="1" aria-label={ariaLabel} value={value || ""} isDisabled={isDisabled} onChange={(e) => onChange(e.target.value || "", listed.find((r) => r._id === e.target.value) || null)}>
        <option value="">{rows.length ? "Choose" : "No match yet: type to search"}</option>
        {listed.map((r) => <option key={r._id} value={r._id}>{r.__label || labelOf(r)}</option>)}
      </Select>
    </HStack>
  );
}
