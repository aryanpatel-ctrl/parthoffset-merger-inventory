import { useState } from "react";
import { Box, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalHeader, ModalOverlay, Select, Text } from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import { printLabels } from "../../../shared/scan/printLabels";
import { Act, Grid, NumberBox, box } from "./parts";
import { fillOf } from "./rackFill";

/** The racks of the stores: added, renamed, how many pallets each holds, taken out of use; their labels are scanned when a rack is counted */
export default function RacksDialog({ isOpen, onClose, racks, stores, at: here, act }) {
  const [name, setName] = useState("");
  const [holds, setHolds] = useState("");
  const [store, setStore] = useState(here || "");
  const [edit, setEdit] = useState({});
  const at = store || (stores.length === 1 ? stores[0].id : "");
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="2xl" scrollBehavior="inside">
      <ModalOverlay /><ModalContent data-testid="racks-dialog"><ModalHeader fontSize="1rem">Racks</ModalHeader><ModalCloseButton />
        <ModalBody pb={5}>
          <Flex gap={3} align="flex-end" mb={4} wrap="wrap">
            {stores.length > 1 && <FormControl w="190px"><CustomFormLabel>Store</CustomFormLabel><Select {...box} value={at} onChange={(e) => setStore(e.target.value)} aria-label="Store"><option value="">Choose</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></FormControl>}
            <FormControl w="190px"><CustomFormLabel>New rack</CustomFormLabel><Input {...box} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="Rack A1" aria-label="New rack" data-testid="rack-name" /></FormControl>
            <FormControl w="120px"><CustomFormLabel>Holds (pallets)</CustomFormLabel><NumberBox value={holds} onChange={setHolds} label="Holds" testId="rack-holds" width="110px" placeholder="No limit" /></FormControl>
            <Act testId="rack-add" why={!at ? "Choose the store" : name.trim() ? "" : "Write the rack's name"} onClick={() => act("/racks", { storageLocationId: at, name, maxPallets: holds }, () => { setName(""); setHolds(""); })}>Add rack</Act>
            {racks.some((r) => r.status === 1) && <Act plain onClick={() => printLabels({ title: "Racks", labels: racks.filter((r) => r.status === 1).map((r) => ({ code: r.name, title: r.name, lines: [r.location] })) })}>Print labels</Act>}
          </Flex>
          {racks.length ? <Grid head={["Rack", "Store", "#Pallets", "#Holds", ""]} rows={racks.map((r) => ({
            key: r.id, cells: [
              edit[r.id] === undefined ? <Text key="n" color={r.status === 1 ? undefined : "gray.400"}>{r.name}{r.status === 1 ? "" : " (not in use)"}</Text> : <Input key="n" {...box} w="150px" maxLength={40} value={edit[r.id].name} onChange={(e) => setEdit((s) => ({ ...s, [r.id]: { ...s[r.id], name: e.target.value } }))} aria-label={`Name of ${r.name}`} />,
              r.location, fillOf(r),
              edit[r.id] === undefined ? r.maxPallets ?? "No limit" : <NumberBox key="h" value={edit[r.id].maxPallets} onChange={(v) => setEdit((s) => ({ ...s, [r.id]: { ...s[r.id], maxPallets: v } }))} label={`${r.name} holds`} width="90px" placeholder="No limit" />,
              <Flex key="a" gap={2} justify="flex-end">
                {edit[r.id] === undefined ? <Act plain onClick={() => setEdit((s) => ({ ...s, [r.id]: { name: r.name, maxPallets: r.maxPallets ?? "" } }))} testId={`rack-edit-${r.name}`}>Edit</Act>
                  : <Act onClick={() => act(`/racks/${r.id}`, edit[r.id], () => setEdit((s) => { const { [r.id]: _gone, ...rest } = s; return rest; }))}>Save</Act>}
                <Act plain why={r.status === 1 && r.pallets ? "Move its pallets first" : ""} onClick={() => act(`/racks/${r.id}`, { active: r.status !== 1 })}>{r.status === 1 ? "Stop using" : "Use again"}</Act>
              </Flex>],
          }))} /> : <Box fontSize="0.85rem" color="gray.500">No racks yet.</Box>}
        </ModalBody></ModalContent>
    </Modal>
  );
}
