import { useRef, useState } from "react";
import { Flex, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Tag, Text } from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { newSaveKey } from "../../../api/client";
import { getErrorMessage } from "../../../api/query";
import { dropMove, moveScanned, useMoves, useOnline } from "../../../shared/scan/moveQueue";
import { printPallets } from "./labels";
import { Act, Field, Grid, box, unit } from "./parts";
import { n } from "./sheets";

const EMPTY = { code: "", to: "", quantity: "" };
const STATE = { done: ["Moved", "green"], waiting: ["Waiting to be sent", "orange"], refused: ["Refused", "red"] };

/**
 * Pallets moved by scanning (owner 2027-01-01): the pallet's label, then the rack or the store it goes to; the quantity
 * only when a part of it goes (the part gets its own number, its label printed here). Under it what was scanned now. Without internet each scan waits on this computer and is
 * sent by itself later
 */
export default function ScanMoveDialog({ onClose, onMoved }) {
  const client = useQueryClient();
  const online = useOnline();
  const kept = useMoves();
  const [form, setForm] = useState(EMPTY);
  const [asked, setAsked] = useState([]); // in more than one place, until chosen: { key, scanned, choices }
  const [log, setLog] = useState([]); // scanned now, answered by the server: { key, code, to, state, why }
  const pallet = useRef(null);
  const place = useRef(null);
  const busy = useRef(Promise.resolve());
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); };
  const why = !form.code.trim() ? "Scan the pallet" : !form.to.trim() ? "Scan where it goes" : form.quantity !== "" && !(Number(form.quantity) > 0) ? "The quantity is above 0" : "";
  // The boxes are empty again at once for the next scan; the scans are done one after the other, in order
  const run = (scanned) => {
    const note = (state, text, label) => setLog((l) => [{ key: newSaveKey(), ...scanned, state, why: text, label }, ...l].slice(0, 50));
    busy.current = busy.current.then(async () => {
      try {
        const r = await moveScanned(scanned);
        if (r.choose) setAsked((l) => [...l, { key: newSaveKey(), scanned, choices: r.choose }]);
        else if (r.done) { note("done", r.text, r.label); client.invalidateQueries({ queryKey: ["inventory"] }); onMoved?.(); }
      } catch (e) {
        note("refused", getErrorMessage(e, "Not moved"));
      }
    });
  };
  const move = () => {
    if (why) return;
    run({ code: form.code.trim(), to: form.to.trim(), quantity: form.quantity });
    setForm(EMPTY);
    pallet.current?.focus();
  };
  const enter = (then) => (e) => { if (e.key === "Enter") { e.preventDefault(); then(); } };
  const rows = [...[...kept].reverse(), ...log];
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside" initialFocusRef={pallet}>
      <ModalOverlay /><ModalContent data-testid="scan-move"><ModalHeader fontSize="1rem">Scan to move {!online && <Tag size="sm" colorScheme="orange" ml={2} data-testid="scan-offline">No internet</Tag>}</ModalHeader><ModalCloseButton />
        <ModalBody pb={5}>
          <Flex gap={3} align="flex-end" mb={3} wrap="wrap">
            <Field label="Pallet"><Input {...box} ref={pallet} value={form.code} onChange={set("code")} onKeyDown={enter(() => form.code.trim() && place.current?.focus())} placeholder="Scan or type" aria-label="Pallet" data-testid="scan-move-pallet" /></Field>
            <Field label="Goes to (rack or store)"><Input {...box} ref={place} value={form.to} onChange={set("to")} onKeyDown={enter(() => move())} placeholder="Scan or type" aria-label="Goes to" data-testid="scan-move-to" /></Field>
            <Field label="Quantity (empty: all)" w="150px"><Input {...box} type="number" min={0} value={form.quantity} onChange={set("quantity")} onKeyDown={enter(() => move())} aria-label="Quantity" data-testid="scan-move-quantity" /></Field>
            <Act why={why} onClick={() => move()} testId="scan-move-go">Move</Act>
          </Flex>
          {asked.map((a) => { const answer = (from) => { setAsked((l) => l.filter((x) => x !== a)); if (from) run({ ...a.scanned, from }); pallet.current?.focus(); }; return (
            <Flex key={a.key} gap={2} mb={3} wrap="wrap" align="center" data-testid="scan-move-choose">
              <Text fontSize="0.8rem" fontWeight="600">{`${a.scanned.code} to ${a.scanned.to}`}</Text>
              {a.choices.map((p) => <Act key={`${p.itemId}|${p.storageLocationId}`} plain onClick={() => answer(p.storageLocationId)}>{`From ${p.rack ? `${p.rack}, ` : ""}${p.place}: ${n(p.quantity)} ${unit(p.item)}`}</Act>)}
              <Act plain onClick={() => answer(null)}>Leave it</Act>
            </Flex>); })}
          {rows.length > 0 && <Grid testId="scan-move-list" head={["Pallet", "Goes to", "#Quantity", "", "", ""]} rows={rows.map((r) => ({
            key: r.key, cells: [r.code, r.to, r.quantity ? n(r.quantity) : "All", <Tag key="s" size="sm" colorScheme={STATE[r.state][1]}>{STATE[r.state][0]}</Tag>, r.why || "", kept.includes(r) ? <Act key="x" plain onClick={() => dropMove(r.key)}>Remove</Act>
              : r.label ? <Act key="l" onClick={() => printPallets("Pallet labels", [r.label])} testId="scan-move-label">{`Print ${r.label.batch}`}</Act> : ""],
          }))} />}
        </ModalBody></ModalContent>
    </Modal>
  );
}
