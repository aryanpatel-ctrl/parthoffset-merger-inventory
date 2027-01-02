import { useEffect, useState } from "react";
import { Box, FormControl, Select, SimpleGrid, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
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
// What a count asks: its scrap as two figures (owner 2027-01-01), reusable waste (good for a setting) and final scrap
const COUNTS = ["good", "sorting", "reusable", "finalScrap", "waste"];
const WORDS = { good: "Good", sorting: "Sorting", scrap: "Reusable waste", reusable: "Reusable waste", finalScrap: "Final scrap", waste: "Waste" };
const NEW = { bg: "#FFF9E6" };
/** A process's reusable waste as a Make Ready names it: of this job its step, of another job its work order and step */
const lotKey = (woId, fromSeq) => (woId ? `${woId}:${fromSeq}` : String(fromSeq));
const keyOfUse = (u) => (u.fromSeq ? lotKey(u.fromWoId, u.fromSeq) : u.category);
const scan = () => `UI-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** A time that goes on by itself while its step runs */
function Clock({ seconds, goes }) {
  const [at] = useState(() => Date.now());
  const [, tick] = useState(0);
  useEffect(() => { if (!goes) return undefined; const t = setInterval(() => tick((x) => x + 1), 1000); return () => clearInterval(t); }, [goes]);
  return <>{clockWords(seconds + (goes ? (Date.now() - at) / 1000 : 0))}</>;
}

/** Where its sheets are: received, used by the Make Ready, left, counted; both times; its Make Ready's sheets and checks */
export default function SheetFlow({ c, woId, seq, asked, onAsk, onChange }) {
  const { hasPermission } = usePermission();
  const f = c.flow;
  // The sheets its Make Ready used, asked as it stops: good, sorting, and the scrap of each process before it by its step
  const [used, setUsed] = useState({});
  const [out, setOut] = useState({});
  const [uses, setUses] = useState({});
  const [scanId, setScanId] = useState("");
  const [sort, setSort] = useState({ orderId: "", good: "", reason: "" });
  // Why sheets are reusable waste, why final scrap (Master › Reasons › Waste)
  const [why, setWhy] = useState({ reusable: "", finalScrap: "" });
  const setUp = asked;
  useEffect(() => {
    if (!f || !setUp) return;
    if (setUp === "stop") setUsed(f.uses.reduce((all, u) => { const k = keyOfUse(u); return { ...all, [k]: String(Number(all[k] || 0) + u.quantity) }; }, {}));
    if (setUp === "count") {
      setScanId(scan());
      setUses({});
      setWhy({ reusable: "", finalScrap: "" });
      setOut(f.count.orders ? Object.fromEntries(f.count.orders.map((o) => [o.orderId, { good: String(o.good), sorting: String(o.sorting), waste: "" }])) : { all: { good: "", sorting: "", reusable: "", finalScrap: "", waste: "" } });
    }
    if (setUp === "sorting") { const first = f.sorting.find((s) => s.good === null); setSort({ orderId: first?.orderId || "", good: "", reason: "" }); }
  }, [setUp]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!f) return null;

  const { op } = c;
  const what = f.unit === "pcs" ? "pieces" : "sheets";
  const done = f.phase === "counted";
  const entries = c.entries.filter((e) => !e.cancelledAt);
  const sum = (k) => entries.reduce((t, e) => t + (e[k] || 0), 0);
  const cats = COUNTS.filter((x) => x === "good" || (x === "sorting" ? f.count.sorting || f.count.orders : x === "waste" ? f.count.waste : f.count.scrap && !f.count.orders));
  const wasteReasons = c.reasons.waste || [];
  // A reason that needs a note (Other): said in the note
  const noted = wasteReasons.find((r) => r.needsNote && ["reusable", "finalScrap"].some((k) => why[k] === r.code && Number(out.all?.[k]) > 0));
  const parts = f.count.orders ? f.count.orders.map((o) => ({ key: o.orderId, name: `${o.sobNumber || ""} ${o.productName || ""}`.trim(), client: o.clientName, ups: o.ups, asked: o.asked, must: o.must })) : [{ key: "all", must: f.count.must }];
  const total = (p) => cats.reduce((t, k) => t + (Number(out[p.key]?.[k]) || 0), 0);
  const post = async (path, body) => {
    const res = await apiClient.post(`/shop-floor/${woId}/${seq}/${path}`, body);
    onAsk(null);
    if (res?.data) onChange(res.data);
  };
  // What each kind has for this setup: its own uses so far are given again here
  const back = (k) => f.uses.reduce((t, u) => t + (keyOfUse(u) === k ? u.quantity : 0), 0);
  // Reusable waste first (this job's, then other jobs' on the same sheet and board), then Sorting, then Good
  const lots = (f.scraps || []).map((x) => ({ ...x, key: lotKey(x.woId, x.seq) }));
  const kinds = [
    ...lots.filter((x) => x.there + back(x.key) > 0).map((x) => ({ key: x.key, lot: x, name: `${x.label} reusable waste`, from: x.woId ? "Another job, same sheet and board" : "This job", there: x.there + back(x.key), may: f.canScrap })),
    ...["sorting", "good"].map((k) => ({ key: k, name: WORDS[k], from: "This job", there: f.left[k] + back(k), may: true })),
  ];
  const usedOf = (k) => Number(used[k]) || 0;
  const runs = kinds.filter((k) => k.key === "good" || k.key === "sorting").reduce((t, k) => t + k.there - usedOf(k.key), 0);
  // What QC left of the count, once it checked all of it: its rejects are this process's scrap
  const qcDone = done && c.qc?.lotsChecked && c.qc.lots.length > 0 && c.qc.lots.every((l) => !(l.pending > 0) && !(l.sortingPending > 0) && !(l.held > 0) && !(l.rework > 0) && !(l.rejected > 0));
  const qcOf = (k) => c.qc.lots.reduce((t, l) => t + (l[k] || 0), 0);
  // Of what QC scrapped, its final scrap: the rest is reusable waste
  const qcFinal = (c.qc?.decisions || []).filter((d) => !d.cancelledAt).reduce((t, d) => t + (d.scrapFinal || 0), 0) + (c.qc?.records || []).filter((r) => !r.cancelledAt).reduce((t, r) => t + (r.sortingFinal || 0), 0);
  const lotHere = Math.max(0, sum("scrap") - sum("scrapFinal"));
  const share = (m) => String(Math.max(0, Math.min(Math.round(((m.planned * f.opening.total) / (op.inQty || 1)) * 10 ** m.decimals) / 10 ** m.decimals, m.left)));
  const row = (name, of, extra = null, testId = undefined) => (
    <Tr data-testid={testId}><Td {...td}>{name}</Td>{CATS.map((k) => <Td key={k} {...td} {...(k === "scrap" ? NEW : {})}>{of[k] === null || of[k] === undefined ? "-" : n(of[k])}</Td>)}<Td {...td} {...NEW}>{of.final === null || of.final === undefined ? "-" : n(of.final)}</Td><Td {...td}>{of.waste === undefined ? "-" : n(of.waste)}</Td><Td {...td}>{n(of.total)}{extra}</Td></Tr>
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
          <Thead><Tr><Th {...th}></Th><Th {...th}>Good</Th><Th {...th}>Sorting</Th><Th {...th}>Reusable waste</Th><Th {...th}>Final scrap</Th><Th {...th}>Waste</Th><Th {...th}>Total</Th></Tr></Thead>
          <Tbody>
            {row("Received", f.opening, null, "op-flow-opening")}
            {f.uses.map((u) => (
              <Tr key={idOf(u)} data-testid="op-flow-use">
                <Td {...td}>{u.from ? `Make Ready used: ${u.from} reusable waste` : "Make Ready used"}</Td>{CATS.map((k) => <Td key={k} {...td} {...(k === "scrap" ? NEW : {})}>{k === u.category ? `-${n(u.quantity)}` : u.again && k === "scrap" ? `+${n(u.quantity)}` : "-"}</Td>)}
                <Td {...td} {...NEW}>{u.fromSeq ? `+${n(u.quantity)}` : "-"}</Td>
                <Td {...td}>{u.again || u.fromSeq ? "-" : n(u.quantity)}</Td>
                <Td {...td}>{u.again ? "Kept to use again" : "Used"}</Td>
              </Tr>
            ))}
            {(f.uses.length > 0 || f.phase === "ready") && row("Goes to Production", f.left, null, "op-flow-left")}
            {done && op.inUnit === op.outUnit && row("Came out", { good: sum("good"), sorting: f.count.sorting ? sum("sorting") : null, scrap: f.count.scrap ? lotHere : null, final: f.count.scrap ? sum("scrapFinal") : null, waste: sum("waste"), total: sum("good") + sum("sorting") + sum("scrap") + sum("waste") }, null, "op-flow-out")}
            {qcDone && op.inUnit === op.outUnit && f.count.sorting && row("After QC", { good: qcOf("accepted"), sorting: sum("sorting") - qcOf("sortingRejected"), scrap: lotHere + qcOf("scrapped") + qcOf("sortingRejected") - qcFinal, final: sum("scrapFinal") + qcFinal, waste: sum("waste"), total: sum("good") + sum("sorting") + sum("scrap") + sum("waste") }, null, "op-flow-qc")}
          </Tbody>
        </Table>
      </Box>
      {/* Reusable waste this Make Ready can use: of this job's processes before it, and of other jobs on the same sheet and board */}
      {f.makeReadyNeeded && [null, undefined, "make_ready"].includes(f.phase) && lots.length > 0 && (
        <>
          <Text fontSize="sm" fontWeight="bold" mt={4} mb={1}>{`Reusable waste for this Make Ready (${f.unit})`}</Text>
          <Box overflowX="auto">
            <Table size="sm" style={{ width: "100%" }} data-testid="op-scrap-table">
              <Thead><Tr><Th {...th}>From</Th><Th {...th}>Process</Th><Th {...th}>Reusable waste made</Th><Th {...th}>Still there</Th><Th {...th}>For this Make Ready</Th></Tr></Thead>
              <Tbody>{lots.map((x) => (
                <Tr key={x.key} data-testid={`op-scrap-${x.key}`}><Td {...td}>{x.woId ? `${x.woNumber} (another job, same sheet and board)` : "This job"}</Td><Td {...td}>{x.woId ? x.label.replace(`${x.woNumber} `, "") : x.label}</Td><Td {...td}>{n(x.made)}</Td><Td {...td} fontWeight="bold">{n(x.there)}</Td>
                  <Td {...td}>{f.canScrap ? "Can be used" : <Tooltip label={`${op.label} is not ticked "Make Ready may use reusable waste" (Master › Processes)`} hasArrow><Text as="span" color="gray.600">Shown only</Text></Tooltip>}</Td></Tr>))}</Tbody>
            </Table>
          </Box>
        </>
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
        isOpen={asked === "stop"}
        title={`Stop Make Ready: ${op.seq} ${op.label}`}
        confirmLabel="Stop Make Ready" colorScheme="blue" minLength={0} hideReason size="2xl"
        validate={() => {
          const off = kinds.find((k) => usedOf(k.key) > k.there || usedOf(k.key) < 0 || !Number.isInteger(usedOf(k.key)));
          return off ? (usedOf(off.key) > off.there ? `Only ${n(off.there)} ${off.name} are there` : `${off.name}: a whole number, 0 or more`) : runs <= 0 ? "Nothing is left for Production" : "";
        }}
        onClose={() => onAsk(null)}
        onConfirm={() => post("make-ready/stop", { uses: kinds.filter((k) => usedOf(k.key) > 0).map((k) => (k.lot ? { category: "scrap", fromSeq: k.lot.seq, fromWoId: k.lot.woId || null, quantity: usedOf(k.key) } : { category: k.key, quantity: usedOf(k.key) })) })}
      >
        <Table size="sm" mb={2} data-testid="stop-table">
          <Thead><Tr><Th {...th}>{`Which ${what}`}</Th><Th {...th}>From</Th><Th {...th}>There</Th><Th {...th}>Used in Make Ready</Th></Tr></Thead>
          <Tbody>
            {kinds.map((k) => (
              <Tr key={k.key}><Td {...td} {...(k.lot ? NEW : {})}>{k.name}</Td><Td {...td} {...(k.lot ? NEW : {})}>{k.from}</Td><Td {...td} {...(k.lot ? NEW : {})}>{n(k.there)}</Td>
                <Td {...td} {...(k.lot ? NEW : {})}>{k.may ? <CustomInput type="number" min={0} value={used[k.key] ?? ""} isDisabled={!(k.there > 0)} onChange={(e) => setUsed((x) => ({ ...x, [k.key]: e.target.value }))} aria-label={`${k.name} used`} data-testid={`stop-${k.key}`} /> : <Tooltip label={`${op.label} is not ticked "Make Ready may use reusable waste" (Master › Processes)`} hasArrow><Text as="span" color="gray.600">Shown only</Text></Tooltip>}</Td></Tr>
            ))}
            <Tr><Td {...td} fontWeight="bold">Goes to Production</Td><Td {...td} colSpan={3} fontWeight="bold" data-testid="stop-runs">{`${n(runs)} ${f.unit}`}</Td></Tr>
          </Tbody>
        </Table>
      </ReasonDialog>

      <ReasonDialog
        isOpen={asked === "count"}
        title={`What came out: ${op.seq} ${op.label}`}
        confirmLabel="Save" colorScheme="blue" minLength={0} placeholder={noted ? `${noted.label}: say what is wrong` : "Note (optional)"} size="2xl"
        validate={() => {
          const off = parts.find((p) => total(p) !== p.must);
          if (off) return `${off.name ? `${off.name}: ` : ""}it makes ${n(total(off))}, it must make ${n(off.must)}`;
          const asks = ["reusable", "finalScrap"].find((k) => cats.includes(k) && Number(out.all?.[k]) > 0 && wasteReasons.length > 0 && !why[k]);
          return asks ? `Why ${WORDS[asks].toLowerCase()}? Choose a reason` : "";
        }}
        onClose={() => onAsk(null)}
        onConfirm={(note) => {
          if (noted && !note) throw new Error(`"${noted.label}" needs a note: say what is wrong`);
          const figures = (p) => Object.fromEntries(cats.map((k) => [k, Number(out[p.key]?.[k]) || 0]));
          return post("count", {
            scanId, note: note || null, ...(f.count.orders ? { orders: parts.map((p) => ({ orderId: p.key, ...figures(p) })) } : { ...figures(parts[0]), reusableReason: why.reusable || null, scrapReason: why.finalScrap || null }),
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
                  {cats.map((k) => <Td key={k} {...td} minW="70px" {...(k === "reusable" || k === "finalScrap" ? NEW : {})}><CustomInput type="number" min={0} value={out[p.key]?.[k] ?? ""} onChange={(e) => setOut((x) => ({ ...x, [p.key]: { ...x[p.key], [k]: e.target.value } }))} aria-label={`${p.name ? `${p.name} ` : ""}${WORDS[k]}`} data-testid={`count-${k}`} /></Td>)}
                  <Td {...td} fontWeight="bold" color={total(p) === p.must ? "green.700" : "red.600"} data-testid="count-total">{`${n(total(p))} of ${n(p.must)}`}</Td>
                </Tr>
              ))}
              {/* Why its sheets are reusable waste, why final scrap */}
              {!f.count.orders && cats.includes("reusable") && wasteReasons.length > 0 && (
                <Tr>
                  {cats.map((k) => (k === "reusable" || k === "finalScrap" ? (
                    <Td key={k} {...td} {...NEW}>
                      <Select {...select} value={why[k]} isDisabled={!(Number(out.all?.[k]) > 0)} onChange={(e) => setWhy((x) => ({ ...x, [k]: e.target.value }))} aria-label={`Why ${WORDS[k].toLowerCase()}`} data-testid={`count-why-${k}`}>
                        <option value="">Why</option>
                        {wasteReasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                      </Select>
                    </Td>) : <Td key={k} {...td}></Td>))}
                  <Td {...td}></Td>
                </Tr>
              )}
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
