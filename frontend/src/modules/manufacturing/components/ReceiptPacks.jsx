import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Flex, Input, Text } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { ReasonDialog } from "../../../shared/doc";
import { useDocAction } from "../../../shared/doc/useFlowDoc";
import { formatNumber } from "../../../shared/doc/format.js";
import { ErpGrid, ErpSection } from "../../../shared/erp";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";

/**
 * A Production Receipt's packs (owner 2026-12-13, the workflow PDF: "Pack IDs recorded at packing; held packs stay
 * blocked"): Record packs (pieces per pack: numbered on, the last the rest); a pack held with a reason is blocked
 * finished goods (dispatch can't take it) until it is released
 */
export default function ReceiptPacks({ receiptId, mayChange }) {
  const [data, setData] = useState(null);
  const [perPack, setPerPack] = useState("");
  const [holding, setHolding] = useState(null);
  const [releasing, setReleasing] = useState(null);
  const { busy, act } = useDocAction();
  const load = useCallback(() => {
    apiClient.get(`/fg-packs/of-receipt/${receiptId}`).then((res) => setData(res?.data ?? null)).catch(() => setData({ packs: [], count: 0, held: 0 }));
  }, [receiptId]);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;
  const n = Number(perPack);
  const why = !(Number.isInteger(n) && n > 0) ? "Type the pieces per pack (a whole number)" : data.held ? "A pack is held: release it first" : "";
  const record = async () => {
    if (await act(() => apiClient.post(`/fg-packs/of-receipt/${receiptId}`, { perPack: n }), { title: "Packs recorded", message: `Packs of ${formatNumber(n)} pieces` }, "Packs not recorded")) { setPerPack(""); load(); }
  };
  const hold = async (reason) => {
    await act(() => apiClient.post(`/fg-packs/${idOf(holding)}/hold`, { reason }), { title: "Pack held", message: `${holding.code}: dispatch can't take it` }, "Not held", { rethrow: true });
    setHolding(null); load();
  };
  const release = async (note) => {
    await act(() => apiClient.post(`/fg-packs/${idOf(releasing)}/release`, { note }), { title: "Pack released", message: `${releasing.code}: usable again` }, "Not released", { rethrow: true });
    setReleasing(null); load();
  };
  return (
    <ErpSection title={data.count ? `Packs (${data.count}${data.held ? `, ${data.held} held` : ""})` : "Packs"} testId="prd-packs"
      right={mayChange ? (
        <Flex gap={2} align="center">
          <Input size="xs" w="7rem" type="number" min={1} placeholder="Pieces a pack" value={perPack} onChange={(e) => setPerPack(e.target.value)} data-testid="prd-packs-per" />
          <Button size="xs" variant="outline" isDisabled={!!why} title={why || undefined} isLoading={busy} onClick={record} data-testid="prd-packs-record">{data.count ? "Record again" : "Record packs"}</Button>
        </Flex>
      ) : null}>
      {data.count ? (
        <ErpGrid testId="prd-pack-rows" rows={data.packs} rowKey={(p) => idOf(p)} columns={[
          { key: "code", label: "Pack" },
          { key: "itemName", label: "Product" },
          { key: "batch", label: "Batch" },
          { key: "quantity", label: "Pieces", isNumeric: true, render: (p) => formatNumber(p.quantity) },
          { key: "state", label: "Status", render: (p) => (p.held ? <Flex direction="column"><Badge colorScheme="red" w="fit-content">Held</Badge><Text fontSize="xs" color="fg.subtle">{p.holdReason}</Text></Flex> : <Badge colorScheme="green">Usable</Badge>) },
          ...(mayChange ? [{ key: "act", label: "", render: (p) => (p.held
            ? <Button size="xs" variant="ghost" onClick={() => setReleasing(p)} data-testid={`pack-release-${p.packNo}`}>Release</Button>
            : <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setHolding(p)} data-testid={`pack-hold-${p.packNo}`}>Hold</Button>) }] : []),
        ]} />
      ) : <Text fontSize="sm" color="fg.subtle">No packs recorded yet</Text>}
      <ReasonDialog isOpen={!!holding} title={`Hold ${holding?.code ?? ""}?`} prompt="Its pieces become blocked finished goods: dispatch can't take them until it is released."
        placeholder="Why (e.g. corner crushed in the stack)" confirmLabel="Hold it" colorScheme="red" closeLabel="Back" minLength={5} onConfirm={hold} onClose={() => setHolding(null)} />
      <ReasonDialog isOpen={!!releasing} title={`Release ${releasing?.code ?? ""}?`} prompt={`Held for: ${releasing?.holdReason ?? ""}. Its pieces are usable again.`}
        placeholder="What was found (optional)" confirmLabel="Release it" closeLabel="Back" minLength={0} onConfirm={release} onClose={() => setReleasing(null)} />
    </ErpSection>
  );
}
