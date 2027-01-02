import { useCallback, useEffect, useRef, useState } from "react";
import { Box, Flex, FormControl, Input, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import apiClient from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import { useCustomToast } from "../../../hooks/useCustomToast";
import CustomButton from "../../../shared/components/forms/CustomButton";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { n } from "./sheets";

/**
 * What the inventory pages share about pallets (owner 2027-01-01): a table, a quantity box, a button that says on hover
 * why it can't be pressed, and the calls to /inventory-desk
 */
const BASE = "/inventory-desk";
const small = { height: "1.6rem", fontSize: "0.75rem" };
export const box = { size: "sm", fontSize: "0.8rem", bg: "white", border: "1px solid", borderColor: "gray.300", borderRadius: "md", _hover: { borderColor: "gray.400" }, _focus: { borderColor: "#275B9B" }, _placeholder: { color: "gray.500" } };

/** A paper's unit in words ("sheets"); anything else its own */
export const unit = (item) => (item?.uom === "Sheets" ? "sheets" : item?.uom ?? "");

/** "3,000 sheets" */
export const said = (item, q) => `${n(q)} ${unit(item)}`;

/** An item by its name; a paper's size and GSM under it, a customer's own paper says whose */
export function ItemName({ item }) {
  return (
    <Box minW="160px" maxW="320px" whiteSpace="normal">
      <Text fontWeight="600">{item?.name}</Text>
      {item?.paper && (item.size || item.gsm) ? <Text fontSize="0.7rem" color="gray.500">{[item.size, item.gsm ? `${item.gsm} GSM` : null].filter(Boolean).join(", ")}</Text> : null}
      {item?.owner ? <Text fontSize="0.7rem" color="#B7791F" fontWeight="600">{`${item.owner}'s own paper`}</Text> : null}
    </Box>
  );
}

/** A button that can't be pressed says why on hover; busy while its act runs, never pressed twice */
export function Act({ children, onClick, why, plain, testId, ...rest }) {
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    try { await onClick?.(); } finally { setBusy(false); }
  };
  return (
    <Tooltip label={why || ""} isDisabled={!why} shouldWrapChildren hasArrow>
      <CustomButton designType={plain ? 3 : 1} style={small} isDisabled={!!why} isLoading={busy} onClick={press} data-testid={testId} {...rest}>{children}</CustomButton>
    </Tooltip>
  );
}

export const NumberBox = ({ value, onChange, label, testId, width = "100px", ...rest }) => (
  <Input {...box} type="number" min={0} w={width} textAlign="right" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} data-testid={testId} onWheel={(e) => e.currentTarget.blur()} {...rest} />
);

/** head: words, a number column's with a leading "#"; rows: { key, cells, onClick?, selected?, testId? } */
export function Grid({ head, rows, testId }) {
  return (
    <Box overflowX="auto" data-testid={testId}>
      <Table size="sm" variant="simple" sx={{ td: { py: 2, px: 2.5, fontSize: "0.8rem", verticalAlign: "top" }, th: { py: 2, px: 2.5, fontSize: "0.7rem", textTransform: "none", letterSpacing: 0, color: "#4C585B", bg: "#F7FAFC", whiteSpace: "nowrap" } }}>
        <Thead><Tr>{head.map((h, i) => <Th key={i} isNumeric={h[0] === "#"}>{h[0] === "#" ? h.slice(1) : h}</Th>)}</Tr></Thead>
        <Tbody>
          {rows.map((r) => (
            <Tr key={r.key} onClick={r.onClick} cursor={r.onClick ? "pointer" : undefined} bg={r.selected ? "#EBF4FF" : undefined} _hover={r.onClick ? { bg: r.selected ? "#EBF4FF" : "#F7FAFC" } : undefined} data-testid={r.testId}>
              {r.cells.map((c, i) => <Td key={i} isNumeric={head[i]?.[0] === "#"}>{c}</Td>)}
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}

export const Field = ({ label, children, w = "190px" }) => <FormControl w={w}><CustomFormLabel>{label}</CustomFormLabel>{children}</FormControl>;

/** A label scanned (the scanner types it and presses Enter) or its number typed */
export function Scan({ label, onScan, onPick, testId, w = "190px" }) {
  const [code, setCode] = useState("");
  const [choices, setChoices] = useState([]);
  // A code found in several places: onScan answers them and one button a place is shown, onPick takes the one pressed
  const send = async () => { const c = code.trim(); if (!c) return; setCode(""); setChoices([]); const many = await onScan(c); if (Array.isArray(many)) setChoices(many); };
  const field = <Field label={label} w={w}><Input {...box} value={code} placeholder="Scan or type" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(); } }} aria-label={label} data-testid={testId} /></Field>;
  return (
    <Flex align="flex-end" gap={2} wrap="wrap">
      {field}
      {choices.map((p) => (
        <CustomButton key={`${p.storageLocationId}|${p.batch}`} designType={3} style={small} onClick={() => { setChoices([]); onPick(p); }} data-testid={`${testId}-choice`}>{`${p.batch || p.item?.name}, ${p.rack || p.place}, ${n(p.quantity)} ${unit(p.item)}`}</CustomButton>
      ))}
    </Flex>
  );
}

/** What a pallet's label says: the pallets of that number with stock (asked now, never from a cache) */
export const findPallets = async (code) => (await apiClient.get(`${BASE}/store/find?code=${encodeURIComponent(code)}`))?.data ?? [];

/** One item, by the old screens' short id and the platform's own (its first 24 letters) */
export const sameId = (a, b) => !!a && !!b && String(a).replace(/-/g, "").slice(0, 24).toLowerCase() === String(b).replace(/-/g, "").slice(0, 24).toLowerCase();

/** Data of a dialog or a section: read when it opens, when `path` changes and after each act */
export function useDesk(path) {
  const [state, setState] = useState({ data: null, error: null, path: null });
  const turn = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++turn.current;
    try {
      const res = await apiClient.get(`${BASE}${path}`);
      if (mine === turn.current) setState({ data: res.data, error: null, path });
    } catch (e) {
      if (mine === turn.current) setState((s) => ({ ...s, error: getErrorMessage(e, "Could not load. Try again."), path }));
    }
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { ...state, loading: !state.data && !state.error, reload: load };
}

/** An act of a page: sent, the server's words shown, what the inventory pages hold is read again */
export function useAct(reload) {
  const { showSuccess, showError } = useCustomToast();
  const client = useQueryClient();
  return useCallback(async (path, body = {}, then) => {
    try {
      const res = await apiClient.post(`${BASE}${path}`, body);
      showSuccess(res.message || "Saved");
      client.invalidateQueries({ queryKey: ["inventory"] });
      await then?.(res.data);
      await reload?.();
      return res;
    } catch (e) {
      showError("Not done", getErrorMessage(e, "Something went wrong"));
      return null;
    }
  }, [reload, showSuccess, showError, client]);
}
