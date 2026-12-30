import { useEffect, useState } from "react";
import { Box, Checkbox, FormControl, HStack, Select, SimpleGrid, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { usePermission } from "../../../hooks/usePermission";
import { clockWords } from "../woWords";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const select = { size: "sm", fontSize: "0.8rem" };
const n = (v) => Number(v || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const idOf = (x) => x?._id ?? x?.id;
const CATS = ["good", "sorting", "scrap"];
const WORDS = { good: "Good", sorting: "Sorting", scrap: "Scrap", waste: "Waste" };
const scan = () => `UI-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** A time that goes on by itself while its step runs */
function Clock({ seconds, goes }) {
  const [at] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => { if (!goes) return undefined; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [goes]);
  return <>{clockWords(seconds + (goes ? (Date.now() - at) / 1000 : 0))}</>;
}

/** Where its sheets are: received, used by the Make Ready, left, counted; both times; its Make Ready's sheets and checks */
export default function SheetFlow({ c, woId, seq, may, asked, onAsk, onChange, busy, act }) {
  const { hasPermission } = usePermission();
  const f = c.flow;
  const [use, setUse] = useState({ category: "", quantity: "", again: false });
  const [out, setOut] = useState({});
  const [uses, setUses] = useState({});
  const [scanId, setScanId] = useState("");
  const [sort, setSort] = useState({ orderId: "", good: "", reason: "" });
  const setUp = asked;
  useEffect(() => {
    if (!f || !setUp) return;
    if (setUp === "use") setUse({ category: f.takesFirst, quantity: "", again: f.againDefault });
    if (setUp === "count") {
      setScanId(scan());
      setUses({});
      setOut(f.count.orders ? Object.fromEntries(f.count.orders.map((o) => [o.orderId, { good: String(o.good), sorting: String(o.sorting), waste: "" }])) : { all: { good: "", sorting: "", scrap: f.kept ? String(f.kept) : "", waste: "" } });
    }
    if (setUp === "sorting") { const first = f.sorting.find((s) => s.good === null); setSort({ orderId: first?.orderId || "", good: "", reason: "" }); }
  }, [setUp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!f) return null;

  const { op } = c;
  const what = f.unit === "pcs" ? "pieces" : "sheets";
  const done = f.phase === "counted";
  const entries = c.entries.filter((e) => !e.cancelledAt);
  const sum = (k) => entries.reduce((t, e) => t + (e[k] || 0), 0);
  const cats = [...CATS.filter((x) => x === "good" || (x === "sorting" ? f.count.sorting || f.count.orders : f.count.scrap)), ...(f.count.waste ? ["waste"] : [])];
  const parts = f.count.orders ? f.count.orders.map((o) => ({ key: o.orderId, name: `${o.sobNumber || ""} ${o.productName || ""}`.trim(), client: o.clientName, ups: o.ups, asked: o.asked, must: o.must })) : [{ key: "all", must: f.count.must }];
  const total = (p) => cats.reduce((t, k) => t + (Number(out[p.key]?.[k]) || 0), 0);
  const post = async (path, body) => {
    const res = await apiClient.post(`/shop-floor/${woId}/${seq}/${path}`, body);
    onAsk(null);
    if (res?.data) onChange(res.data);
  };
  const takeOff = async (u) => { const res = await act(() => apiClient.post(`/shop-floor/${woId}/${seq}/make-ready/uses/${idOf(u)}/remove`, {}), "Taken off", "Not taken off"); if (res?.data) onChange(res.data); };
  const share = (m) => String(Math.max(0, Math.min(Math.round(((m.planned * f.opening.total) / (op.inQty || 1)) * 10 ** m.decimals) / 10 ** m.decimals, m.left)));
  const row = (name, of, extra = null, testId = undefined) => (
    <Tr data-testid={testId}><Td {...td}>{name}</Td>{CATS.map((k) => <Td key={k} {...td}>{of[k] === null || of[k] === undefined ? "-" : n(of[k])}</Td>)}<Td {...td}>{of.waste === undefined ? "-" : n(of.waste)}</Td><Td {...td}>{n(of.total)}{extra}</Td></Tr>
  );
  const rejects = (c.reasons.qcReject || []);
  const sortRow = f.sorting.find((s) => s.orderId === sort.orderId);
  const bad = sortRow && sort.good !== "" ? sortRow.quantity - Number(sort.good) : 0;

  return (
    <Box mt={4} data-testid="op-flow" data-phase={f.phase || "none"}>
      {f.phase && (
        <SimpleGrid columns={{ base: 1, sm: 2, md: 4 }} spacing={5} w="100%" mb={2}>
          {f.makeReadyNeeded && <FormControl><CustomFormLabel>Make Ready time</CustomFormLabel><Text fontSize="0.9rem" fontWeight="bold" color={f.ticking === "make_ready" ? "green.700" : undefined} data-testid="op-make-ready-time"><Clock key={`m${f.phase}${f.seconds.makeReady}`} seconds={f.seconds.makeReady} goes={f.ticking === "make_ready"} /></Text></FormControl>}
          <FormControl><CustomFormLabel>Production time</CustomFormLabel><Text fontSize="0.9rem" fontWeight="bold" color={f.ticking === "production" ? "green.700" : undefined} data-testid="op-production-time"><Clock key={`p${f.phase}${f.seconds.production}`} seconds={f.seconds.production} goes={f.ticking === "production"} /></Text></FormControl>
          <FormControl><CustomFormLabel>Paused</CustomFormLabel><Text fontSize="0.9rem">{clockWords(f.seconds.paused)}</Text></FormControl>
          {f.tools.length > 0 && <FormControl><CustomFormLabel>{[...new Set(f.tools.map((t) => t.label))].join(", ")}</CustomFormLabel><Text fontSize="0.9rem" color={f.toolsOkAt ? "green.700" : "orange.600"}>{f.toolsOkAt ? "Checked OK" : "Not checked yet"}</Text></FormControl>}
        </SimpleGrid>
      )}
      <Text fontSize="sm" fontWeight="bold" mb={1}>{`Count (${f.unit})`}</Text>
      <Box overflowX="auto">
        <Table size="sm" style={{ width: "100%" }} data-testid="op-flow-table">
          <Thead><Tr><Th {...th}></Th><Th {...th}>Good</Th><Th {...th}>Sorting</Th><Th {...th}>Scrap (use again)</Th><Th {...th}>Waste</Th><Th {...th}>Total</Th></Tr></Thead>
          <Tbody>
            {row("Received", f.opening, null, "op-flow-opening")}
            {f.uses.map((u) => (
              <Tr key={idOf(u)} data-testid="op-flow-use">
                <Td {...td}>Make Ready used</Td>{CATS.map((k) => <Td key={k} {...td}>{k === u.category ? `-${n(u.quantity)}` : u.again && k === "scrap" ? `+${n(u.quantity)}` : "-"}</Td>)}
                <Td {...td}>{u.again ? "-" : n(u.quantity)}</Td>
                <Td {...td}><HStack spacing={2}><Text as="span">{u.again ? "Kept to use again" : "Waste"}</Text>{f.phase === "make_ready" && may && <CustomButton designType={3} onClick={() => takeOff(u)} isLoading={busy} style={btn} data-testid="op-flow-unuse">Take off</CustomButton>}</HStack></Td>
              </Tr>
            ))}
            {f.uses.length > 0 && row("Left for Production", f.left, null, "op-flow-left")}
            {done && op.inUnit === op.outUnit && row("Came out", { good: sum("good"), sorting: f.count.sorting ? sum("sorting") : null, scrap: f.count.scrap ? sum("scrap") : null, waste: sum("waste"), total: sum("good") + sum("sorting") + sum("scrap") + sum("waste") }, null, "op-flow-out")}
          </Tbody>
        </Table>
      </Box>
      {f.phase === "make_ready" && c.run?.status !== "paused" && f.left.total > 0 && (
        <Box mt={2}><Tooltip label="You do not have the right to run the shop floor (workOrder_floor)" isDisabled={may} shouldWrapChildren hasArrow>
          <CustomButton onClick={() => onAsk("use")} isDisabled={!may} style={btn} data-testid="op-flow-use-add">{`Use ${f.uses.length ? "more " : ""}${what}`}</CustomButton></Tooltip></Box>
      )}

      {/* At Blanking each sales order's own pieces, and its Sorting ones checked before it goes on */}
      {f.sorting.length > 0 && (
        <>
          <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>Sorting pieces</Text>
          <Box overflowX="auto">
            <Table size="sm" style={{ width: "100%" }} data-testid="op-sorting-table">
              <Thead><Tr><Th {...th}>Sales order</Th><Th {...th}>Product</Th><Th {...th}>Sorting</Th><Th {...th}>Good</Th><Th {...th}>Bad</Th><Th {...th}></Th></Tr></Thead>
              <Tbody>
                {f.sorting.map((s) => (
                  <Tr key={s.orderId}>
                    <Td {...td}>{s.sobNumber || "-"}</Td><Td {...td}>{s.productName || "-"}</Td><Td {...td}>{n(s.quantity)}</Td><Td {...td}>{s.good === null ? "-" : n(s.good)}</Td><Td {...td}>{s.bad === null ? "-" : n(s.bad)}{s.note ? ` (${s.note})` : ""}</Td>
                    <Td {...td}>{s.good !== null ? <Tag size="sm" bg="#0BB783" color="white">Checked</Tag> : (
                      <Tooltip label="You do not have the right to record in-process QC (workOrder_qc)" isDisabled={hasPermission("workOrder_qc")} shouldWrapChildren hasArrow>
                        <CustomButton onClick={() => { onAsk("sorting"); setTimeout(() => setSort({ orderId: s.orderId, good: "", reason: "" }), 0); }} isDisabled={!hasPermission("workOrder_qc")} style={btn} data-testid={`op-sort-${s.sobNumber}`}>Check</CustomButton>
                      </Tooltip>)}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        </>
      )}

      <ReasonDialog
        isOpen={asked === "use"}
        title={`Used in Make Ready: ${op.seq} ${op.label}`}
        confirmLabel="Use" colorScheme="blue" minLength={0} placeholder="Note (optional)"
        validate={() => (!(Number(use.quantity) > 0) ? `How many ${what} were used?` : Number(use.quantity) > f.left[use.category] ? `Only ${n(f.left[use.category])} ${WORDS[use.category]} are there` : "")}
        onClose={() => onAsk(null)}
        onConfirm={() => post("make-ready/uses", { category: use.category, quantity: Number(use.quantity), again: f.canAgain && use.again })}
      >
        <SimpleGrid columns={2} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>{`Which ${what}`}</CustomFormLabel>
            <Select {...select} value={use.category} onChange={(e) => setUse((x) => ({ ...x, category: e.target.value }))} aria-label={`Which ${what}`} data-testid="use-category">
              {["scrap", "sorting", "good"].filter((k) => f.left[k] > 0).map((k) => <option key={k} value={k}>{`${WORDS[k]} (${n(f.left[k])} there)`}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Used</CustomFormLabel><CustomInput type="number" min={0} value={use.quantity} onChange={(e) => setUse((x) => ({ ...x, quantity: e.target.value }))} aria-label="Used" data-testid="use-quantity" /></FormControl>
        </SimpleGrid>
        {f.canAgain && <Checkbox size="sm" mb={2} isChecked={use.again} onChange={(e) => setUse((x) => ({ ...x, again: e.target.checked }))} data-testid="use-again">Can be used again (kept as Scrap); else waste</Checkbox>}
      </ReasonDialog>

      <ReasonDialog
        isOpen={asked === "count"}
        title={`What came out: ${op.seq} ${op.label}`}
        confirmLabel="Save" colorScheme="blue" minLength={0} placeholder="Note (optional)"
        validate={() => { const off = parts.find((p) => total(p) !== p.must); return off ? `${off.name ? `${off.name}: ` : ""}it makes ${n(total(off))}, it must make ${n(off.must)}` : ""; }}
        onClose={() => onAsk(null)}
        onConfirm={(note) => {
          const figures = (p) => Object.fromEntries(cats.map((k) => [k, Number(out[p.key]?.[k]) || 0]));
          return post("count", {
            scanId, note: note || null, ...(f.count.orders ? { orders: parts.map((p) => ({ orderId: p.key, ...figures(p) })) } : figures(parts[0])),
            materials: c.materials.filter((m) => uses[m.mrLineId] !== undefined).map((m) => ({ mrLineId: m.mrLineId, quantity: Number(uses[m.mrLineId]) || 0 })),
          });
        }}
      >
        <Box overflowX="auto" mb={2}>
          <Table size="sm">
            <Thead><Tr>{f.count.orders && <Th {...th}>Sales order</Th>}{cats.map((k) => <Th key={k} {...th}>{WORDS[k]}</Th>)}<Th {...th}>{`Total (${op.outUnit})`}</Th></Tr></Thead>
            <Tbody>
              {parts.map((p) => (
                <Tr key={p.key}>
                  {f.count.orders && <Td {...td}>{p.name}<Text color="gray.600">{`${p.ups} UPS, ordered ${n(p.asked)}`}</Text></Td>}
                  {cats.map((k) => <Td key={k} {...td} minW="70px"><CustomInput type="number" min={0} value={out[p.key]?.[k] ?? ""} onChange={(e) => setOut((x) => ({ ...x, [p.key]: { ...x[p.key], [k]: e.target.value } }))} aria-label={`${p.name ? `${p.name} ` : ""}${WORDS[k]}`} data-testid={`count-${k}`} /></Td>)}
                  <Td {...td} fontWeight="bold" color={total(p) === p.must ? "green.700" : "red.600"} data-testid="count-total">{`${n(total(p))} of ${n(p.must)}`}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
        {c.materials.length > 0 && (
          <Table size="sm" mb={2}>
            <Thead><Tr><Th {...th}>Material used</Th><Th {...th}>Quantity</Th></Tr></Thead>
            <Tbody>
              {c.materials.map((m) => (
                <Tr key={m.mrLineId}><Td {...td}>{m.itemName} <Text as="span" color="gray.500">{`(${n(m.left)} ${m.uom} left)`}</Text></Td>
                  <Td {...td}><CustomInput type="number" min={0} step="any" value={uses[m.mrLineId] ?? share(m)} onChange={(e) => setUses((x) => ({ ...x, [m.mrLineId]: e.target.value }))} aria-label={`${m.itemName} used`} /></Td></Tr>
              ))}
            </Tbody>
          </Table>
        )}
      </ReasonDialog>

      <ReasonDialog
        isOpen={asked === "sorting"}
        title="Check the Sorting pieces"
        confirmLabel="Save" colorScheme="blue" minLength={0} placeholder="Note"
        validate={() => (!sortRow ? "Choose the sales order" : sort.good === "" ? "How many are good?" : bad < 0 ? `Only ${n(sortRow.quantity)} are there` : bad > 0 && !sort.reason ? `Why are ${n(bad)} bad?` : "")}
        onClose={() => onAsk(null)}
        onConfirm={(note) => post("sorting", { orderId: sort.orderId, good: Number(sort.good), reason: bad > 0 ? sort.reason : null, note: note || null })}
      >
        <SimpleGrid columns={2} spacing={2} mb={2}>
          <FormControl><CustomFormLabel>Sales order</CustomFormLabel>
            <Select {...select} value={sort.orderId} onChange={(e) => setSort((x) => ({ ...x, orderId: e.target.value }))} aria-label="Sales order">
              {f.sorting.filter((s) => s.good === null).map((s) => <option key={s.orderId} value={s.orderId}>{`${s.sobNumber} (${n(s.quantity)})`}</option>)}
            </Select></FormControl>
          <FormControl><CustomFormLabel>Good</CustomFormLabel><CustomInput type="number" min={0} value={sort.good} onChange={(e) => setSort((x) => ({ ...x, good: e.target.value }))} aria-label="Good" data-testid="sort-good" /></FormControl>
          <FormControl><CustomFormLabel>Bad</CustomFormLabel><CustomInput value={sort.good === "" ? "-" : n(bad)} isReadOnly aria-label="Bad" /></FormControl>
          {bad > 0 && <FormControl><CustomFormLabel>Why bad</CustomFormLabel>
            <Select {...select} value={sort.reason} onChange={(e) => setSort((x) => ({ ...x, reason: e.target.value }))} aria-label="Why bad" data-testid="sort-reason">
              <option value="">Choose</option>
              {rejects.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </Select></FormControl>}
        </SimpleGrid>
      </ReasonDialog>
    </Box>
  );
}
