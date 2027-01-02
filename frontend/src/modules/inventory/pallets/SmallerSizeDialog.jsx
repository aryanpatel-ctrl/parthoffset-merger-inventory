import { useState } from "react";
import { Flex, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, Text } from "@chakra-ui/react";
import { Act, Field, NumberBox, box, useAct } from "./parts";

const num = (v) => Number(v) || 0;

/** Rejected sheets that are good for a smaller size: cut, they go into stock as that size (the rest stays on the return) */
export default function SmallerSizeDialog({ returnId, lines, onClose, onDone }) {
  const [f, setF] = useState({ lineId: lines.length === 1 ? String(lines[0]._id) : "", widthIn: "", lengthIn: "", sheets: "" });
  const act = useAct();
  const line = lines.find((l) => String(l._id) === f.lineId);
  const set = (x) => setF((s) => ({ ...s, ...x }));
  const stop = !line ? "Choose the paper" : !(num(f.widthIn) > 0 && num(f.lengthIn) > 0) ? "Write the smaller size" : !(num(f.sheets) > 0) ? "Write the good sheets after cutting" : "";
  return (
    <Modal isOpen onClose={onClose} size="lg"><ModalOverlay /><ModalContent data-testid="smaller-size"><ModalHeader fontSize="1rem">Use for a smaller size</ModalHeader><ModalCloseButton />
      <ModalBody pb={5}>
        {lines.length > 1
          ? <Field label="Paper" w="100%"><Select {...box} value={f.lineId} onChange={(e) => set({ lineId: e.target.value })} aria-label="Paper" data-testid="smaller-line"><option value="">Choose</option>{lines.map((l) => <option key={l._id} value={String(l._id)}>{l.label}</option>)}</Select></Field>
          : <Text fontSize="0.85rem">{line?.label}</Text>}
        <Flex gap={4} mt={3} wrap="wrap">
          <Field label="Width (inch)" w="110px"><NumberBox value={f.widthIn} onChange={(v) => set({ widthIn: v })} label="Width (inch)" testId="smaller-width" /></Field>
          <Field label="Length (inch)" w="110px"><NumberBox value={f.lengthIn} onChange={(v) => set({ lengthIn: v })} label="Length (inch)" testId="smaller-length" /></Field>
          <Field label="Good sheets after cutting" w="170px"><NumberBox width="130px" value={f.sheets} onChange={(v) => set({ sheets: v })} label="Good sheets after cutting" testId="smaller-sheets" /></Field>
        </Flex>
        <Flex justify="flex-end" mt={4}><Act why={stop} testId="smaller-save" onClick={() => act(`/returns/${returnId}/smaller`, { lineId: f.lineId, widthIn: num(f.widthIn), lengthIn: num(f.lengthIn), sheets: num(f.sheets) }, async () => { onClose(); await onDone?.(); })}>Use it</Act></Flex>
      </ModalBody></ModalContent></Modal>
  );
}
