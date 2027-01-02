import { useState } from "react";
import { Box, Flex, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, Text } from "@chakra-ui/react";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { Act, Field, Grid, ItemName, NumberBox, Scan, box, unit, useAct, useDesk } from "./parts";

/**
 * One rack counted: every pallet that stands in it, with no system quantity shown. What differs becomes a Stock
 * Reconciliation for the approver
 */
export default function CountRackDialog({ onClose, onCounted }) {
  const { showError } = useCustomToast();
  const places = useDesk("/racks");
  const [at, setAt] = useState("");
  const [typed, setTyped] = useState({});
  const [storageLocationId, rackId] = at.split("|");
  const path = at ? `/store/count?storageLocationId=${storageLocationId}&rackId=${rackId}` : null;
  const list = useDesk(path);
  const act = useAct();
  const racks = (places.data?.racks ?? []).filter((r) => r.status === 1);
  const ready = !!at && list.path === path && !!list.data && !list.error;
  const rows = ready ? list.data : [];
  const key = (r) => `${r.itemId}|${r.batch}`;
  const choose = (v) => { setAt(v); setTyped({}); };
  const scan = (code) => {
    const r = racks.find((x) => x.name.toLowerCase() === code.toLowerCase());
    if (r) choose(`${r.storageLocationId}|${r.id}`); else showError("Not found", `${code} is not a rack`);
  };
  const stop = !at ? "Choose the rack" : !rows.length ? "This rack is empty" : rows.some((r) => (typed[key(r)] ?? "") === "") ? "Count every pallet in the rack (0 when it is not there)" : "";
  const save = () => act("/store/count", { storageLocationId, rackId, lines: rows.map((r) => ({ itemId: r.itemId, batch: r.batch, counted: Number(typed[key(r)]) })) }, () => { onCounted?.(); onClose(); });
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside"><ModalOverlay /><ModalContent data-testid="count-rack"><ModalHeader fontSize="1rem">Count a rack</ModalHeader><ModalCloseButton />
      <ModalBody pb={5}>
        <Flex gap={5} wrap="wrap" align="flex-end">
          <Scan label="Scan the rack" onScan={scan} testId="count-scan" />
          <Field label="Rack" w="260px"><Select {...box} value={at} onChange={(e) => choose(e.target.value)} aria-label="Rack" data-testid="count-rack-of"><option value="">Choose</option>
            {racks.map((r) => <option key={r.id} value={`${r.storageLocationId}|${r.id}`}>{`${r.name}, ${r.location}`}</option>)}
            {(places.data?.stores ?? []).map((s) => <option key={s.id} value={`${s.id}|none`}>{`${s.name}, not in a rack`}</option>)}</Select></Field>
        </Flex>
        {list.error && at ? <Text mt={3} fontSize="0.8rem" color="gray.500">{list.error}</Text> : null}
        {rows.length ? <Box mt={3}><Grid head={["Pallet", "Item", "#Counted"]} rows={rows.map((r) => ({ key: key(r), cells: [
          <b key="b">{r.batch || "No number"}</b>, <ItemName key="i" item={r.item} />,
          <Flex key="c" gap={1} justify="flex-end" align="center"><NumberBox value={typed[key(r)] ?? ""} onChange={(v) => setTyped((s) => ({ ...s, [key(r)]: v }))} label={`Counted ${r.batch || r.item?.name}`} testId={`count-${r.batch}`} /><Text fontSize="0.7rem">{unit(r.item)}</Text></Flex>,
        ] }))} /></Box> : ready ? <Text mt={3} fontSize="0.8rem" color="gray.500">This rack is empty.</Text> : null}
        <Flex justify="flex-end" mt={4}><Act why={stop} onClick={save} testId="count-save">Save count</Act></Flex>
      </ModalBody></ModalContent></Modal>
  );
}
