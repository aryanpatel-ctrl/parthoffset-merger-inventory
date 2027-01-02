import { useState } from "react";
import { Flex, Input, Select, Text } from "@chakra-ui/react";
import { getErrorMessage } from "../../../api/query";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { FieldSection, ReasonDialog } from "../../../shared/doc";
import { Act, Field, Grid, box, said, useAct, useDesk } from "./parts";
import RacksDialog from "./RacksDialog";
import { printPallets } from "./labels";
import { fillOf, isFull } from "./rackFill";

const keyOf = (p) => `${p.itemId}|${p.storageLocationId}|${p.batch}`;

/** The racks of every store, opened from the pallets' section and from Stock Balance */
export function Racks({ at, onClose, onChanged }) {
  const desk = useDesk("/racks");
  const act = useAct(async () => { await desk.reload(); await onChanged?.(); });
  if (!desk.data) return null;
  return <RacksDialog isOpen onClose={onClose} racks={desk.data.racks} stores={desk.data.stores} at={at} act={act} />;
}

/**
 * Where each pallet stands: the pallets of one GRN (`grn`) or one item (`item`) in the stores, the rack of each chosen
 * and put away in one act, their labels printed. Nothing is shown when there is no pallet, or no right to see stock
 */
export default function PalletRacks({ grn, item, from = "", onPut }) {
  const { hasPermission } = usePermission();
  const { showError } = useCustomToast();
  const maySee = hasPermission("inventoryStock_read");
  const mayMove = hasPermission("stockTransfer_create");
  const { data, reload } = useDesk(maySee && (grn || item) ? `/lots?${grn ? `grn=${grn}` : `item=${item}`}` : null);
  const act = useAct(async () => { await reload(); await onPut?.(); });
  const [to, setTo] = useState({});
  const [racksOpen, setRacksOpen] = useState(false);
  const [back, setBack] = useState(null); // { challanNo, vehicleNo }
  const lots = data?.lots ?? [];
  if (!lots.length) return null;
  const chosen = lots.filter((p) => to[keyOf(p)] && to[keyOf(p)] !== p.rackId);
  const put = () => act("/lots/rack", { lots: chosen.map((p) => ({ itemId: p.itemId, storageLocationId: p.storageLocationId, batch: p.batch, rackId: to[keyOf(p)] })) }, () => setTo({}));
  const print = async () => {
    try { await printPallets(from || "Pallets", lots.map((p) => ({ ...p, from }))); } catch (e) { showError("Not printed", getErrorMessage(e)); }
  };
  const owner = lots[0].item?.owner; // the customer whose own paper it is
  const no = mayMove ? "" : "You do not have the right to move stock";
  return (
    <FieldSection label={`Pallets in the store (${lots.length})`} id="pallet-racks">
      <Grid testId="pallet-racks" head={["Pallet", "Item", "#In stock", "Store", "Rack"]} rows={lots.map((p) => {
        const racks = data.racks.filter((r) => r.storageLocationId === p.storageLocationId);
        return { key: keyOf(p), cells: [
          <Text key="b" as="span" fontWeight="600">{p.batch}</Text>, p.item?.name, said(p.item, p.quantity), p.place,
          mayMove && racks.length
            ? <Select key="r" {...box} w="160px" value={to[keyOf(p)] ?? p.rackId ?? ""} onChange={(e) => setTo((s) => ({ ...s, [keyOf(p)]: e.target.value }))} aria-label={`Rack of ${p.batch}`} data-testid={`rack-of-${p.batch}`}>{!p.rackId && <option value="">Choose</option>}{racks.map((r) => <option key={r.id} value={r.id} disabled={isFull(r) && r.id !== p.rackId}>{r.maxPallets ? `${r.name} (${isFull(r) ? "full" : fillOf(r)})` : r.name}</option>)}</Select>
            : p.rack ?? "–",
        ] };
      })} />
      <Flex gap={2} mt={2} justify="flex-end">
        {item && owner && <Act plain why={no} onClick={() => setBack({ challanNo: "", vehicleNo: "" })} testId="return-balance">{`Return balance to ${owner}`}</Act>}
        <Act plain onClick={print} testId="pallet-labels">Print pallet labels</Act>
        <Act plain why={no} onClick={() => setRacksOpen(true)} testId="racks-open">Racks</Act>
        <Act why={no || (chosen.length ? "" : data.racks.length ? "Choose a rack first" : "Add a rack first")} onClick={put} testId="put-away">Put away</Act>
      </Flex>
      <ReasonDialog isOpen={!!back} title={`Return balance to ${owner}`} prompt="What no job holds goes back to the customer." confirmLabel="Return" colorScheme="blue" hideReason minLength={0} onClose={() => setBack(null)}
        onConfirm={() => act(`/customer-paper/balance/${item}`, back, () => setBack(null))}>
        {back && <Flex gap={3} mb={2}>
          <Field label="Challan no."><Input {...box} value={back.challanNo} onChange={(e) => setBack((b) => ({ ...b, challanNo: e.target.value }))} aria-label="Challan no." /></Field>
          <Field label="Vehicle no."><Input {...box} value={back.vehicleNo} onChange={(e) => setBack((b) => ({ ...b, vehicleNo: e.target.value.toUpperCase() }))} aria-label="Vehicle no." /></Field>
        </Flex>}
      </ReasonDialog>
      {racksOpen && <Racks at={lots[0].storageLocationId} onClose={() => setRacksOpen(false)} onChanged={reload} />}
    </FieldSection>
  );
}
