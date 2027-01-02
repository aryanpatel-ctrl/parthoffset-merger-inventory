import { useRef, useState } from "react";
import { Box, Flex, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, Text } from "@chakra-ui/react";
import { ReasonDialog } from "../components";
import { usePermission } from "../../../hooks/usePermission";
import { formatDateTime } from "../../../shared/doc/format";
import { Act, Field, Grid, box, useAct, useDesk } from "./parts";
import { fillOf, isFull } from "./rackFill";
import { n } from "./sheets";

const KINDS = { rack: "Rack", machine: "Machine", place: "Store or place", label: "Words" };
const START = { rack: [4, 3], machine: [7, 4], place: [14, 10], label: [7, 2] };
const keyOf = (s) => `${s.kind}|${s.refId || s.label}|${s.x}|${s.y}`;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);

/** How full a rack is, by its colour: empty, pallets in it, full */
const rackLook = (r) => (isFull(r) ? ["#FFE2E5", "#F64E60"] : r.pallets ? ["#E1F0FF", "#3699FF"] : ["#FFFFFF", "#A0AEC0"]);

/** A box as it is drawn: its words and colours from what stands there now */
const lookOf = (s, data) => {
  if (s.kind === "label") return { title: s.label, lines: [], bg: "transparent", line: "transparent" };
  const ref = data[`${s.kind}s`].find((x) => x.id === s.refId);
  if (!ref) return { title: "Not in use", lines: [], bg: "#EDF2F7", line: "#A0AEC0", gone: true };
  if (s.kind === "rack") { const [bg, line] = rackLook(ref); return { title: ref.name, lines: [fillOf(ref)], bg, line }; }
  if (s.kind === "machine") return { title: ref.name, lines: [ref.job || "Free"], bg: ref.job ? "#C9F7F5" : "#F7FAFC", line: ref.job ? "#1BC5BD" : "#A0AEC0" };
  return { title: ref.name, lines: [], bg: "#FFFDF5", line: "#FFA800", place: true };
};

/**
 * The floor map (owner 2027-01-01): racks with how full they are, machines with the job running on them, stores and
 * words, where they stand on the floor. A rack pressed shows its pallets. Edit: boxes are added, dragged, made bigger by
 * their corner and taken off; Save keeps a new version, shown once another person approves it. Moving a box moves no stock
 */
export default function FloorMapDialog({ onClose }) {
  const { hasPermission } = usePermission();
  const mayEdit = hasPermission("stockTransfer_create");
  const { data, error, reload } = useDesk("/floor-map");
  const mayApprove = hasPermission("stockAdjustment_approve");
  const [seeing, setSeeing] = useState(false); // the drawing that waits
  const [refusing, setRefusing] = useState(false);
  const act = useAct(reload);
  const [shapes, setShapes] = useState(null); // while it is edited
  const [picked, setPicked] = useState(null); // edit: the box's place in the list; else the rack shown
  const [add, setAdd] = useState({ kind: "rack", refId: "", label: "" });
  const board = useRef(null);
  const drag = useRef(null);
  const editing = !!shapes;
  const waiting = data?.waiting;
  const drawn = shapes ?? (seeing && waiting ? waiting.shapes : data?.shapes) ?? [];
  const rack = !editing && picked ? data?.racks.find((r) => r.id === picked) : null;
  const lots = useDesk(rack ? `/racks/${rack.id}/lots` : null);
  const W = data?.width ?? 48;
  const H = data?.height ?? 30;
  const left = (kind) => (data?.[`${kind}s`] ?? []).filter((x) => !drawn.some((s) => s.kind === kind && s.refId === x.id));
  const fit = (s) => { const w = clamp(s.w, 1, W); const h = clamp(s.h, 1, H); return { ...s, w, h, x: clamp(s.x, 0, W - w), y: clamp(s.y, 0, H - h) }; };
  const change = (i, more) => setShapes((l) => l.map((s, k) => (k === i ? fit({ ...s, ...more }) : s)));
  const remove = (i) => { setShapes((l) => l.filter((_, k) => k !== i)); setPicked(null); };
  const addWhy = add.kind === "label" ? (add.label.trim() ? "" : "Write the words") : add.refId ? "" : left(add.kind).length ? "Choose which" : "All of them are on the map";
  const addBox = () => {
    const [w, h] = START[add.kind];
    // The first free spot, so a new box never hides another
    const free = (x, y) => drawn.every((s) => x + w <= s.x || s.x + s.w <= x || y + h <= s.y || s.y + s.h <= y);
    let spot = [0, 0];
    find: for (let y = 0; y + h <= H; y += 1) for (let x = 0; x + w <= W; x += 1) if (free(x, y)) { spot = [x, y]; break find; }
    setShapes((l) => [...l, { kind: add.kind, refId: add.kind === "label" ? null : add.refId, label: add.kind === "label" ? add.label.trim() : null, x: spot[0], y: spot[1], w, h }]);
    setPicked(drawn.length);
    setAdd((a) => ({ ...a, refId: "", label: "" }));
  };
  const down = (i, how) => (e) => {
    if (!editing) return;
    e.stopPropagation();
    e.preventDefault();
    setPicked(i);
    const r = board.current.getBoundingClientRect();
    drag.current = { i, how, x: e.clientX, y: e.clientY, from: drawn[i], cw: r.width / W, ch: r.height / H };
    board.current.setPointerCapture(e.pointerId);
  };
  const moveTo = (e) => {
    const d = drag.current;
    if (!d) return;
    const dx = Math.round((e.clientX - d.x) / d.cw);
    const dy = Math.round((e.clientY - d.y) / d.ch);
    change(d.i, d.how === "move" ? { x: d.from.x + dx, y: d.from.y + dy } : { w: clamp(d.from.w + dx, 1, W - d.from.x), h: clamp(d.from.h + dy, 1, H - d.from.y) });
  };
  const keys = (i) => (e) => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const s = drawn[i];
    if (!editing) { if ((e.key === "Enter" || e.key === " ") && s.kind === "rack") { e.preventDefault(); setPicked(s.refId); } return; }
    if (by) { e.preventDefault(); change(i, e.shiftKey ? { w: s.w + by[0], h: s.h + by[1] } : { x: s.x + by[0], y: s.y + by[1] }); } else if (e.key === "Delete" || e.key === "Backspace") remove(i);
  };
  const save = () => act("/floor-map", { version: data.latest, shapes }, () => { setShapes(null); setPicked(null); setSeeing(true); });
  const decide = (approve, note) => act("/floor-map/decide", { version: waiting.version, approve, note }, () => { setSeeing(false); setRefusing(false); setPicked(null); });
  const decideWhy = waiting?.mine ? "You drew it: another person approves it" : mayApprove ? "" : "You do not have the right to approve it";
  return (
    <Modal isOpen onClose={onClose} size="full" closeOnEsc={!editing}>
      <ModalOverlay /><ModalContent data-testid="floor-map"><ModalHeader fontSize="1rem" pb={1}>Floor map</ModalHeader><ModalCloseButton />
        <ModalBody pb={4}>
          {!data ? <Text fontSize="0.85rem" color="gray.500">{error || "Loading…"}</Text> : (
            <>
              <Flex gap={3} align="flex-end" mb={2} wrap="wrap" minH="52px">
                {editing ? (
                  <>
                    <Field label="Add" w="140px"><Select {...box} value={add.kind} onChange={(e) => setAdd({ kind: e.target.value, refId: "", label: "" })} aria-label="What to add">{Object.entries(KINDS).map(([k, w]) => <option key={k} value={k}>{w}</option>)}</Select></Field>
                    {add.kind === "label"
                      ? <Field label="Words"><Input {...box} maxLength={40} value={add.label} onChange={(e) => setAdd((a) => ({ ...a, label: e.target.value }))} aria-label="Words" /></Field>
                      : <Field label="Which"><Select {...box} value={add.refId} onChange={(e) => setAdd((a) => ({ ...a, refId: e.target.value }))} aria-label="Which"><option value="">Choose</option>{left(add.kind).map((x) => <option key={x.id} value={x.id}>{x.location ? `${x.name}, ${x.location}` : x.name}</option>)}</Select></Field>}
                    <Act plain why={addWhy} onClick={addBox} testId="map-add">Add to the map</Act>
                    <Act plain why={picked === null ? "Choose a box first" : ""} onClick={() => remove(picked)} testId="map-remove">Take off</Act>
                    <Act onClick={save} testId="map-save">Save</Act>
                    <Act plain onClick={() => { setShapes(null); setPicked(null); }}>Back</Act>
                  </>
                ) : (
                  <>
                    <Act why={mayEdit ? "" : "You do not have the right to change the map"} onClick={() => { setShapes(waiting ? waiting.shapes : data.shapes); setPicked(null); }} testId="map-edit">Edit map</Act>
                    {waiting && <>
                      <Act plain onClick={() => { setSeeing((s) => !s); setPicked(null); }} testId="map-see">{seeing ? "See the map in use" : "See the new map"}</Act>
                      {seeing && <Act why={decideWhy} onClick={() => decide(true)} testId="map-approve">Approve</Act>}
                      {seeing && <Act plain why={decideWhy} onClick={() => setRefusing(true)} testId="map-refuse">Refuse</Act>}
                      <Text fontSize="0.75rem" color="#B7791F" fontWeight="600" pb={1} data-testid="map-waiting">{`Version ${waiting.version}, ${waiting.savedBy || "-"}, waits for approval`}</Text>
                    </>}
                    {data.version > 0 && !seeing && <Text fontSize="0.75rem" color="gray.500" pb={1}>{`Version ${data.version}, ${data.savedBy || "-"}, ${formatDateTime(data.savedAt)}`}</Text>}
                  </>
                )}
              </Flex>
              <Flex gap={4} align="flex-start" direction={{ base: "column", lg: "row" }}>
                <Box ref={board} position="relative" flex="1" w="100%" maxW={`calc((100vh - 150px) * ${W / H})`} border="1px solid" borderColor="gray.300" borderRadius="md" overflow="hidden" bg="white" data-testid="map-board"
                  sx={{ aspectRatio: `${W} / ${H}`, touchAction: editing ? "none" : undefined, backgroundImage: editing ? "linear-gradient(#EDF2F7 1px, transparent 1px), linear-gradient(90deg, #EDF2F7 1px, transparent 1px)" : undefined, backgroundSize: `${100 / W}% ${100 / H}%` }}
                  onPointerMove={moveTo} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onPointerDown={() => editing && setPicked(null)}>
                  {!drawn.length && <Flex position="absolute" inset={0} align="center" justify="center" fontSize="0.85rem" color="gray.500">Nothing is drawn yet.</Flex>}
                  {drawn.map((s, i) => {
                    const look = lookOf(s, data);
                    const on = editing ? picked === i : s.kind === "rack" && picked === s.refId;
                    const press = editing || (s.kind === "rack" && !look.gone);
                    return (
                      <Flex key={editing ? i : keyOf(s)} position="absolute" direction="column" align="center" justify={look.place ? "flex-start" : "center"} textAlign="center" overflow="hidden" px="2px"
                        left={`${(s.x / W) * 100}%`} top={`${(s.y / H) * 100}%`} w={`${(s.w / W) * 100}%`} h={`${(s.h / H) * 100}%`} zIndex={look.place ? 1 : 2}
                        bg={look.bg} border="1.5px solid" borderColor={on ? "#275B9B" : look.line} borderStyle={look.place ? "dashed" : "solid"} boxShadow={on ? "0 0 0 2px #275B9B55" : undefined} borderRadius="sm"
                        cursor={editing ? "move" : press ? "pointer" : "default"} tabIndex={press ? 0 : undefined} role={press ? "button" : undefined} title={[look.title, ...look.lines].join(", ")} aria-label={[look.title, ...look.lines].join(", ")} data-testid={`map-${s.kind}-${look.title}`}
                        onPointerDown={down(i, "move")} onKeyDown={keys(i)} onClick={() => { if (!editing && press) setPicked(s.refId); }}>
                        <Text fontSize="0.7rem" fontWeight="600" lineHeight="1.15" noOfLines={2}>{look.title}</Text>
                        {look.lines.map((l) => <Text key={l} fontSize="0.65rem" lineHeight="1.15" noOfLines={1}>{l}</Text>)}
                        {editing && <Box position="absolute" right={0} bottom={0} w="10px" h="10px" bg="#275B9B" opacity={on ? 1 : 0.35} cursor="nwse-resize" onPointerDown={down(i, "size")} data-testid={`map-size-${look.title}`} />}
                      </Flex>
                    );
                  })}
                </Box>
                {/* Always there, so the map keeps its size when a rack is pressed */}
                <Box w={{ base: "100%", lg: "340px" }} flexShrink={0} data-testid="map-rack">
                  {rack ? <>
                    <Text fontWeight="600" fontSize="0.9rem" mb={2}>{`${rack.name}, ${rack.location}: ${fillOf(rack)} pallet${rack.pallets === 1 && !rack.maxPallets ? "" : "s"}`}</Text>
                    {lots.data?.length ? <Grid head={["Pallet", "Item", "#Quantity"]} rows={lots.data.map((l) => ({ key: `${l.batch}|${l.item}`, cells: [l.batch, l.item, `${n(l.quantity)} ${l.uom}`] }))} /> : <Text fontSize="0.8rem" color="gray.500">{lots.error || (lots.data ? "No pallets." : "Loading…")}</Text>}
                  </> : !editing && <Text fontSize="0.8rem" color="gray.500">Press a rack to see its pallets.</Text>}
                </Box>
              </Flex>
            </>
          )}
        </ModalBody></ModalContent>
      <ReasonDialog isOpen={refusing} title="Refuse the new map?" prompt="The map in use stays." placeholder="Why" confirmLabel="Refuse" minLength={3} onConfirm={(note) => decide(false, note)} onClose={() => setRefusing(false)} />
    </Modal>
  );
}
