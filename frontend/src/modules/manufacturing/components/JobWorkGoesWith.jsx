import { useEffect, useState } from "react";
import { Box, Checkbox, FormControl, HStack, Select, SimpleGrid, Table, Tag, Tbody, Td, Text, Th, Thead, Tooltip, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";

const th = { px: "4px", py: "4px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left", lineHeight: "1.2" };
const td = { px: "4px", py: "2px", fontSize: "0.75rem", border: "1px solid #4C585B", whiteSpace: "normal", textAlign: "left" };
const n = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const btn = { height: "1.5rem", fontSize: "0.75rem" };
const cell = { size: "xs", fontSize: "0.75rem", height: "1.5rem" };
const when = (v) => (v ? new Date(v).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** The draft's choices as the form edits them: a quantity left empty is the line's share */
const formOf = (g) => ({
  materials: g.materials.map((m) => ({ mrLineId: m.mrLineId, send: !!m.send, quantity: m.send && m.quantity !== m.share ? String(m.quantity) : "", reason: m.reason || "" })),
  tools: g.tools.filter((t) => t.toolId).map((t) => ({ toolId: t.toolId, send: !!t.send, reason: t.reason || "" })),
  others: g.others.map((o) => ({ description: o.description, quantity: String(o.quantity), unit: o.unit, mustReturn: !!o.mustReturn, note: o.note || "" })),
  reusable: (g.reusable || []).map((r) => ({ woId: r.woId, seq: r.seq, quantity: r.quantity ? String(r.quantity) : "" })),
});

/** A line's problem (from the last save), on hover of a small mark; never a warning box */
const Why = ({ why }) => (why ? (
  <Tooltip label={why} hasArrow><Tag size="sm" bg="#D9534F" color="white" cursor="help">Check</Tag></Tooltip>
) : null);

/**
 * What goes with a job work order (owner 2026-12-25), on its page. Draft: each material line of the operation ticked
 * (store material: its share by default; a floor item such as the lamination adhesive: only if ticked), how much, why not
 * or why less; each tool ticked (why not: the job worker has its own); other things typed (a sample, a proof: how many,
 * whether it must come back). Saved with its own button; Send waits for the save. Sent: what went, was used, came back;
 * each tool marked back (OK or damaged with what happened) and each thing back or kept with why, before it closes
 */
// Where a material goes from: the store (straight to the job worker: owner 2026-12-25), the job's work in process
// (issued to it before), or the floor
const FROM = { store: "Store", wip: "Work in process", floor: "Floor" };

export default function JobWorkGoesWith({ j, id, may, onChange, onDirty }) {
  const g = j.goesWith;
  const draft = j.status === "draft";
  const [form, setForm] = useState(() => formOf(g));
  const [dirty, setDirty] = useState(false);
  const { busy, act } = useDocAction();
  const [ask, setAsk] = useState(null);
  const [damaged, setDamaged] = useState("ok");
  const [backQty, setBackQty] = useState("");

  useEffect(() => { setForm(formOf(j.goesWith)); setDirty(false); }, [j]);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);

  const edit = (part, i, k, value) => {
    setForm((f) => ({ ...f, [part]: f[part].map((x, idx) => (idx === i ? { ...x, [k]: value } : x)) }));
    setDirty(true);
  };
  const addOther = () => { setForm((f) => ({ ...f, others: [...f.others, { description: "", quantity: "1", unit: "Nos", mustReturn: true, note: "" }] })); setDirty(true); };
  const dropOther = (i) => { setForm((f) => ({ ...f, others: f.others.filter((_, idx) => idx !== i) })); setDirty(true); };
  const save = async () => {
    const res = await act(() => apiClient.put(`/job-work/${id}/goes-with`, {
        materials: form.materials.map((m) => ({ mrLineId: m.mrLineId, send: m.send, quantity: m.send && m.quantity !== "" ? Number(m.quantity) : null, reason: m.reason || null })),
        tools: form.tools.map((t) => ({ toolId: t.toolId, send: t.send, reason: t.send ? null : t.reason || null })),
        others: form.others.map((o) => ({ description: o.description, quantity: o.quantity === "" ? null : Number(o.quantity), unit: o.unit, mustReturn: o.mustReturn, note: o.note || null })),
        reusable: form.reusable.map((r) => ({ woId: r.woId, seq: r.seq, quantity: Number(r.quantity) || 0 })),
      }), "What goes with it is saved", "Not saved");
    if (res?.data) onChange(res.data);
  };
  const post = async (path, body) => {
    const res = await apiClient.post(`/job-work/${id}/${path}`, body);
    setAsk(null);
    if (res?.data) onChange(res.data);
  };
  const ro = !draft || !may;
  // A part with nothing in it is not shown (owner 2026-12-27); a draft keeps Add a line for the other things
  const others = draft ? form.others : g.others;

  return (
    <Box data-testid="jwo-goes-with">
      <HStack mt={4} mb={1} justify="space-between">
        <Text fontSize="sm" fontWeight="bold">Goes with it</Text>
        {draft && may && (
          <HStack>
            <Tooltip label="Nothing changed" isDisabled={dirty} shouldWrapChildren hasArrow>
              <CustomButton onClick={save} isLoading={busy} isDisabled={!dirty} style={btn} data-testid="jwo-goes-save">Save what goes</CustomButton>
            </Tooltip>
          </HStack>
        )}
      </HStack>

      {j.sheets && (
        <>
          <Text fontSize="xs" fontWeight="600" mb={1}>Sheets</Text>
          <Box overflowX="auto" mb={3}>
            <Table size="sm" data-testid="jwo-sheets" style={{ width: "100%", minWidth: "max-content" }}>
              <Thead><Tr><Th {...th}>What</Th><Th {...th}>From</Th><Th {...th}>{draft ? "Goes" : "Sent"}</Th>{!draft && <><Th {...th}>Back</Th><Th {...th}>At the job worker</Th></>}</Tr></Thead>
              <Tbody>
                <Tr data-testid="jwo-sheets-line">
                  <Td {...td}>{`${j.wo?.productName || "The job"}: ${j.op?.label || ""} to do`}</Td>
                  <Td {...td}>{j.sheets.from.length ? j.sheets.from.join(", ") : "Store (first step)"}</Td>
                  <Td {...td}>{n(j.sheets.quantity)} {j.sheets.unit}</Td>
                  {!draft && <><Td {...td}>{n(j.sheets.received)} {j.sheets.unit}</Td><Td {...td}>{n(j.sheets.outside)} {j.sheets.unit}</Td></>}
                </Tr>
              </Tbody>
            </Table>
          </Box>
        </>
      )}

      {/* Reusable waste for the job worker's setting (owner 2027-01-01): of this job's processes, then of other jobs on the same sheet and board */}
      {(g.reusable || []).length > 0 && (
        <>
          <Text fontSize="xs" fontWeight="600" mb={1}>{`Reusable waste for its Make Ready (${j.op?.inUnit || ""})`}</Text>
          <Box overflowX="auto" mb={3}>
            <Table size="sm" data-testid="jwo-reusable" style={{ width: "100%", minWidth: "max-content" }}>
              <Thead><Tr><Th {...th}>Process</Th><Th {...th}>From</Th>{draft ? <><Th {...th}>There now</Th><Th {...th}>Sends</Th></> : <><Th {...th}>Sent</Th><Th {...th}>Back unused</Th><Th {...th}>{j.status === "closed" ? "Used there" : "At the job worker"}</Th></>}</Tr></Thead>
              <Tbody>
                {g.reusable.map((r, i) => (
                  <Tr key={`${r.woId}:${r.seq}`} data-testid="jwo-reusable-line">
                    <Td {...td}>{r.label}</Td><Td {...td}>{r.own ? "This job" : "Another job, same sheet and board"}</Td>
                    {draft ? <><Td {...td}>{n(r.there)}</Td><Td {...td}><CustomInput {...cell} type="number" min={0} max={r.there} w="90px" value={form.reusable[i]?.quantity ?? ""} placeholder="0" isReadOnly={ro} onChange={(e) => edit("reusable", i, "quantity", e.target.value)} aria-label={`${r.label} reusable waste`} data-testid="jwo-reusable-qty" /></Td></>
                      : <><Td {...td}>{n(r.quantity)}</Td><Td {...td}>{n(r.back)}</Td><Td {...td}>{n(r.left)}</Td></>}
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        </>
      )}

      {g.materials.length > 0 && (<>
      <Text fontSize="xs" fontWeight="600" mb={1}>Material</Text>
      <Box overflowX="auto">
        <Table size="sm" data-testid="jwo-materials" style={{ width: "100%", minWidth: "max-content" }}>
          {draft ? (
            <>
              <Thead><Tr><Th {...th}>Goes</Th><Th {...th}>Item</Th><Th {...th}>From</Th><Th {...th}>Its share</Th><Th {...th}>There now</Th><Th {...th}>Sends</Th><Th {...th}>Why not / why less</Th><Th {...th} /></Tr></Thead>
              <Tbody>
                {g.materials.map((m, i) => {
                  const f = form.materials[i] || {};
                  return (
                    <Tr key={m.mrLineId} data-testid="jwo-goes-material">
                      <Td {...td}><Checkbox size="sm" isChecked={f.send} isDisabled={ro} onChange={(e) => edit("materials", i, "send", e.target.checked)} aria-label={`${m.itemName} goes`} /></Td>
                      <Td {...td}>{m.itemName}</Td>
                      <Td {...td}>{FROM[m.source]}{m.source === "floor" && m.place ? ` (${m.place})` : ""}</Td>
                      <Td {...td}>{n(m.share)} {m.uom}</Td>
                      <Td {...td}>{n(m.there)} {m.uom}</Td>
                      <Td {...td}>{f.send ? <CustomInput {...cell} type="number" w="90px" value={f.quantity} placeholder={String(m.share)} isReadOnly={ro} onChange={(e) => edit("materials", i, "quantity", e.target.value)} aria-label={`${m.itemName} quantity`} /> : "-"}</Td>
                      <Td {...td}>{m.source !== "floor" && (!f.send || (f.quantity !== "" && Number(f.quantity) < m.share)) ? <CustomInput {...cell} minW="180px" value={f.reason} isReadOnly={ro} placeholder="The job worker uses its own?" onChange={(e) => edit("materials", i, "reason", e.target.value)} aria-label={`${m.itemName} why`} /> : "-"}</Td>
                      <Td {...td}>{!dirty && <Why why={m.why} />}</Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </>
          ) : (
            <>
              <Thead><Tr><Th {...th}>Item</Th><Th {...th}>From</Th><Th {...th}>Sent</Th><Th {...th}>Used</Th><Th {...th}>Back</Th><Th {...th}>At the job worker</Th></Tr></Thead>
              <Tbody>
                {g.materials.map((m) => (
                  <Tr key={m.mrLineId}><Td {...td}>{m.itemName}</Td><Td {...td}>{FROM[m.source]}</Td><Td {...td}>{n(m.quantity)} {m.uom}</Td><Td {...td}>{n(m.used)} {m.uom}</Td><Td {...td}>{n(m.backQty)} {m.uom}</Td><Td {...td}>{n(m.left)} {m.uom}</Td></Tr>
                ))}
              </Tbody>
            </>
          )}
        </Table>
      </Box>
      </>)}

      {g.tools.length > 0 && (<>
      <Text fontSize="xs" fontWeight="600" mt={3} mb={1}>Tools</Text>
      <Box overflowX="auto">
        <Table size="sm" data-testid="jwo-tools" style={{ width: "100%", minWidth: "max-content" }}>
          {draft ? (
            <>
              <Thead><Tr><Th {...th}>Goes</Th><Th {...th}>Tool</Th><Th {...th}>Where it is</Th><Th {...th}>Why not</Th><Th {...th} /></Tr></Thead>
              <Tbody>
                {g.tools.map((t) => {
                  const i = form.tools.findIndex((x) => x.toolId === t.toolId);
                  const f = form.tools[i];
                  return (
                    <Tr key={t.toolId || t.label} data-testid="jwo-goes-tool">
                      <Td {...td}>{f ? <Checkbox size="sm" isChecked={f.send} isDisabled={ro} onChange={(e) => edit("tools", i, "send", e.target.checked)} aria-label={`${t.label} goes`} /> : "-"}</Td>
                      <Td {...td}>{t.toolCode ? `${t.label} (${t.toolCode})` : t.label}</Td>
                      <Td {...td}>{t.says}</Td>
                      <Td {...td}>{f && !f.send ? <CustomInput {...cell} minW="180px" value={f.reason} isReadOnly={ro} placeholder="The job worker has its own?" onChange={(e) => edit("tools", i, "reason", e.target.value)} aria-label={`${t.label} why not`} /> : "-"}</Td>
                      <Td {...td}>{!dirty && <Why why={t.why} />}</Td>
                    </Tr>
                  );
                })}
              </Tbody>
            </>
          ) : (
            <>
              <Thead><Tr><Th {...th}>Tool</Th><Th {...th}>Went</Th><Th {...th}>Now</Th><Th {...th} /></Tr></Thead>
              <Tbody>
                {g.tools.map((t) => (
                  <Tr key={t.toolId}>
                    <Td {...td}>{`${t.label} (${t.toolCode})`}</Td>
                    <Td {...td}>{t.from ? `At the job worker already (${t.from.label})` : t.fromRun ? "From the operation on the floor" : `From the tool store${t.sentAt ? `, ${when(t.sentAt)}` : ""}`}</Td>
                    <Td {...td}>{t.out ? "At the job worker" : t.handedTo ? `Stayed there for ${t.handedTo.label}` : t.damaged ? `Back damaged, ${when(t.backAt)}: ${t.backNote}` : `Back, ${when(t.backAt)}`}</Td>
                    <Td {...td}>{t.out && j.status === "sent" && may && <CustomButton onClick={() => { setDamaged("ok"); setAsk({ kind: "tool", t }); }} style={btn} data-testid="jwo-tool-back">Tool back</CustomButton>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </>
          )}
        </Table>
      </Box>
      </>)}

      {(others.length > 0 || (draft && may)) && (
      <HStack mt={3} mb={1} justify="space-between">
        <Text fontSize="xs" fontWeight="600">Other things</Text>
        {draft && may && <CustomButton designType={3} onClick={addOther} style={btn} data-testid="jwo-other-add">Add a line</CustomButton>}
      </HStack>
      )}
      {others.length > 0 && (<>
      <Box overflowX="auto">
        <Table size="sm" data-testid="jwo-others" style={{ width: "100%", minWidth: "max-content" }}>
          {draft ? (
            <>
              <Thead><Tr><Th {...th}>What</Th><Th {...th}>How many</Th><Th {...th}>Unit</Th><Th {...th}>Comes back</Th><Th {...th}>Note</Th><Th {...th} /></Tr></Thead>
              <Tbody>
                {form.others.map((o, i) => (
                  <Tr key={i} data-testid="jwo-other">
                    <Td {...td}><CustomInput {...cell} minW="200px" value={o.description} isReadOnly={ro} placeholder="Approved sample, printed proof…" onChange={(e) => edit("others", i, "description", e.target.value)} aria-label="What" /></Td>
                    <Td {...td}><CustomInput {...cell} w="80px" type="number" value={o.quantity} isReadOnly={ro} onChange={(e) => edit("others", i, "quantity", e.target.value)} aria-label="How many" /></Td>
                    <Td {...td}><CustomInput {...cell} w="80px" value={o.unit} isReadOnly={ro} onChange={(e) => edit("others", i, "unit", e.target.value)} aria-label="Unit" /></Td>
                    <Td {...td}><Checkbox size="sm" isChecked={o.mustReturn} isDisabled={ro} onChange={(e) => edit("others", i, "mustReturn", e.target.checked)} aria-label="Comes back" /></Td>
                    <Td {...td}><CustomInput {...cell} minW="140px" value={o.note} isReadOnly={ro} onChange={(e) => edit("others", i, "note", e.target.value)} aria-label="Note" /></Td>
                    <Td {...td}>{!ro && <CustomButton designType={3} onClick={() => dropOther(i)} style={btn} aria-label="Remove the line">Remove</CustomButton>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </>
          ) : (
            <>
              <Thead><Tr><Th {...th}>What</Th><Th {...th}>Sent</Th><Th {...th}>Comes back</Th><Th {...th}>Back</Th><Th {...th}>Now</Th><Th {...th} /></Tr></Thead>
              <Tbody>
                {g.others.map((o) => (
                  <Tr key={o.id} data-testid="jwo-other">
                    <Td {...td}>{o.note ? `${o.description} (${o.note})` : o.description}</Td>
                    <Td {...td}>{n(o.quantity)} {o.unit}</Td>
                    <Td {...td}>{o.mustReturn ? "Yes" : "No"}</Td>
                    <Td {...td}>{n(o.backQty)} {o.unit}</Td>
                    <Td {...td}>{o.keptReason ? `Kept by the job worker: ${o.keptReason}` : o.stillOut > 0 ? `${n(o.stillOut)} ${o.unit} still out` : o.backQty >= o.quantity ? "Back" : o.mustReturn ? "-" : "Need not come back"}</Td>
                    <Td {...td}>
                      {j.status === "sent" && may && !o.keptReason && o.backQty < o.quantity && (
                        <HStack spacing={1}>
                          <CustomButton onClick={() => { setBackQty(String(o.quantity - o.backQty)); setAsk({ kind: "back", o }); }} style={btn} data-testid="jwo-other-back">Back</CustomButton>
                          {o.mustReturn && <CustomButton designType={3} onClick={() => setAsk({ kind: "kept", o })} style={btn} data-testid="jwo-other-kept">Kept</CustomButton>}
                        </HStack>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </>
          )}
        </Table>
      </Box>
      </>)}

      <ReasonDialog
        isOpen={ask?.kind === "tool"}
        title={ask?.t ? `${ask.t.label} (${ask.t.toolCode}) back` : ""}
        prompt="Back to inspection with the sheets it ran. Damaged: what happened (it is blocked until repaired)."
        placeholder="What happened (when damaged)"
        confirmLabel="Tool back"
        colorScheme="blue"
        minLength={0}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post(`tools/${ask.t.toolId}/back`, { damaged: damaged === "damaged", note: note || null })}
      >
        <FormControl mb={2}><CustomFormLabel>How it came back</CustomFormLabel>
          <Select size="sm" fontSize="0.8rem" value={damaged} onChange={(e) => setDamaged(e.target.value)} aria-label="How it came back">
            <option value="ok">OK</option>
            <option value="damaged">Damaged</option>
          </Select></FormControl>
      </ReasonDialog>
      <ReasonDialog
        isOpen={ask?.kind === "back"}
        title={ask?.o ? `"${ask.o.description}" back` : ""}
        placeholder="Note (optional; kept in its history)"
        confirmLabel="It is back"
        colorScheme="blue"
        minLength={0}
        validate={() => (!(Number(backQty) > 0) ? "How many came back? More than 0" : "")}
        onClose={() => setAsk(null)}
        onConfirm={(note) => post(`items/${ask.o.id}/back`, { quantity: Number(backQty), note: note || null })}
      >
        <SimpleGrid columns={1} mb={2}>
          <FormControl><CustomFormLabel>{`How many (${ask?.o?.unit || ""})`}</CustomFormLabel>
            <CustomInput type="number" value={backQty} onChange={(e) => setBackQty(e.target.value)} data-testid="jwo-other-back-qty" /></FormControl>
        </SimpleGrid>
      </ReasonDialog>
      <ReasonDialog
        isOpen={ask?.kind === "kept"}
        title={ask?.o ? `"${ask.o.description}" kept by the job worker` : ""}
        placeholder="Why the job worker keeps it"
        confirmLabel="Kept"
        colorScheme="blue"
        onClose={() => setAsk(null)}
        onConfirm={(reason) => post(`items/${ask.o.id}/kept`, { reason })}
      />
    </Box>
  );
}
