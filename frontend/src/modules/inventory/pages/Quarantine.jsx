/**
 * Quarantine (#48): goods rejected at QC or at the machine, held in the quarantine bin. In stock, never available.
 * From here the storekeeper releases a lot back to a bin (re-tested OK) or scraps it; each is a Stock Transfer
 * posted at once, so the ledger carries the reason.
 */
import { Link as RouterLink } from "react-router-dom";
import { viewUrlOf } from "../utils/docLifecycle";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Box, Button, Flex, HStack, Link, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { inventoryStockService, stockTransferService, inventoryLocationService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { KPIGrid, ReasonDialog } from "../components";

const money = (v) => `₹${(Number(v) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const ageColor = (days) => (days == null ? "gray" : days > 30 ? "red" : days > 7 ? "orange" : "green");

export default function Quarantine() {
  const { hasPermission } = usePermission();
  const { showSuccess } = useCustomToast();
  const canMove = hasPermission("stockTransfer_create") && hasPermission("stockTransfer_post");
  const [dialog, setDialog] = useState(null); // { type: 'release' | 'scrap', row, toLocation }

  const query = useQuery({
    queryKey: [...qk.inventory.stock.all, "quarantine"],
    queryFn: async ({ signal }) => (await inventoryStockService.getQuarantine({ signal }))?.data ?? { rows: [] },
  });
  const locations = useQuery({
    queryKey: [...qk.inventory.stock.all, "locations-for-release"],
    queryFn: async ({ signal }) => (await inventoryLocationService.getAll({ limit: 500 }, { signal }))?.data ?? [],
    enabled: !!dialog,
  });
  const bins = useMemo(() => {
    const list = locations.data?.data || locations.data || [];
    return (Array.isArray(list) ? list : []).filter((l) => !["quarantine", "scrap", "at_vendor", "in_transit"].includes(l.locationType));
  }, [locations.data]);

  // Release / scrap: a Stock Transfer created and posted at once. The server limits both by what open purchase
  // returns hold in the bin; its refusal is shown in the dialog (ReasonDialog). A draft whose posting is refused is
  // deleted again, so no stray draft is left behind.
  const { run: move } = useDocMutation(async (payload) => {
    const created = await stockTransferService.create(payload);
    const id = created?.data?._id || created?.data?.data?._id;
    try {
      return await stockTransferService.submit(id);
    } catch (error) {
      if (id) await stockTransferService.delete(id).catch(() => {});
      throw error;
    }
  }, { invalidate: "stockTransfer" });

  const confirm = async (reason) => {
    const { type, row, toLocation } = dialog;
    if (type === "release" && !toLocation) throw new Error("Choose the bin to release into");
    await move({
      purpose: type === "release" ? "release_from_quarantine" : "scrap",
      fromLocation: row.location,
      ...(type === "release" ? { toLocation } : {}),
      reason,
      // Only what no open purchase return holds (the rest is reviewed on the return)
      items: [{ inventoryStock: row.stockId, quantity: row.releasable ?? row.quantity }],
    });
    showSuccess(type === "release" ? "Released" : "Scrapped", `${row.releasable ?? row.quantity} ${row.unit} ${row.itemName}`);
    setDialog(null);
    query.refetch();
  };

  const data = query.data || { rows: [], totalQty: 0, totalValue: 0 };
  const rows = data.rows || [];
  const over30 = rows.filter((r) => (r.ageDays || 0) > 30).length;

  return (
    <Box p={4}>
      <Flex justify="space-between" align="center" mb={3} wrap="wrap" gap={2}>
        <Box>
          {/* The top bar names the page (owner 2026-12-21: as SOB, no second title) */}
          <Text fontSize="12px" color="#4C585B">Rejected goods held until they are returned to the supplier, released after a re-test, or scrapped. Never available for issue.</Text>
        </Box>
        <Button size="sm" variant="outline" onClick={() => query.refetch()} isLoading={query.isFetching}>Refresh</Button>
      </Flex>
      <KPIGrid loading={query.isLoading} kpis={[
        { key: "lots", label: "Lots in quarantine", value: rows.length },
        { key: "qty", label: "Quantity", value: data.totalQty },
        { key: "value", label: "Value", value: money(data.totalValue) },
        { key: "old", label: "Older than 30 days", value: over30, colorScheme: over30 ? "red" : "green" },
      ]} />
      {query.isError && <Text color="red.600" fontSize="sm" mt={3}>{getErrorMessage(query.error, "Could not load quarantine")}</Text>}
      <Box overflowX="auto" mt={4}>
        <Table size="sm" variant="simple">
          <Thead>
            <Tr><Th>Item</Th><Th>Batch</Th><Th isNumeric>Qty</Th><Th isNumeric>Value</Th><Th>Since</Th><Th>Age</Th><Th>Source</Th><Th /></Tr>
          </Thead>
          <Tbody>
            {rows.length === 0 && !query.isLoading && (
              <Tr><Td colSpan={8}><Text fontSize="sm" color="fg.subtle" py={4} textAlign="center">Nothing in quarantine.</Text></Td></Tr>
            )}
            {rows.map((r) => (
              <Tr key={r.stockId}>
                <Td><Text fontSize="sm" fontWeight="medium">{r.itemName}</Text>{r.specification && <Text fontSize="xs" color="fg.subtle">{r.specification}</Text>}<Text fontSize="xs" color="fg.subtle">{r.itemType}</Text></Td>
                <Td>
                  <Text fontSize="sm">{r.batchNumber || "—"}</Text>
                  {/* A receipt's rejected goods sit under "QC-<GRN no>": the supplier's lot is shown under it */}
                  {r.supplierLot && <Text fontSize="xs" color="fg.subtle">Lot {r.supplierLot}</Text>}
                </Td>
                <Td isNumeric>{r.quantity} {r.unit}</Td>
                <Td isNumeric>{money(r.value)}</Td>
                <Td>{r.since ? formatDate(r.since) : "—"}</Td>
                <Td><Badge colorScheme={ageColor(r.ageDays)}>{r.ageDays == null ? "—" : `${r.ageDays} d`}</Badge></Td>
                <Td>
                  <Text fontSize="xs">{r.source ? `${r.source.number || r.source.type}` : "—"}</Text>
                  {r.source?.remarks && <Text fontSize="xs" color="fg.subtle" noOfLines={1} maxW="260px">{r.source.remarks}</Text>}
                  {(r.heldBy || []).map((h) => (
                    <Text key={String(h.id)} fontSize="xs" color="orange.600">
                      {h.qty} {r.unit} held for{" "}
                      <Link as={RouterLink} to={viewUrlOf("purchaseReturn", h.id)} textDecoration="underline">{h.returnNumber}</Link>
                      {" "}(keep, retest or scrap it there)
                    </Text>
                  ))}
                </Td>
                <Td>
                  {canMove && (r.releasable ?? r.quantity) > 0 && (
                    <HStack spacing={1} justify="flex-end">
                      <Button size="xs" variant="outline" colorScheme="green" onClick={() => setDialog({ type: "release", row: r, toLocation: "" })}>Release to stock</Button>
                      <Button size="xs" variant="outline" colorScheme="red" onClick={() => setDialog({ type: "scrap", row: r })}>Scrap</Button>
                    </HStack>
                  )}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      <ReasonDialog
        isOpen={!!dialog}
        title={dialog?.type === "release" ? `Release ${dialog.row?.itemName} to stock?` : `Scrap ${dialog?.row?.itemName}?`}
        prompt={dialog?.type === "release" ? `${dialog?.row?.releasable ?? dialog?.row?.quantity} ${dialog?.row?.unit} go back to a usable bin (re-tested OK, deviation accepted…). A Stock Transfer is posted.` : `${dialog?.row?.releasable ?? dialog?.row?.quantity} ${dialog?.row?.unit} are written off. A Stock Transfer is posted; it can be cancelled later.`}
        placeholder={dialog?.type === "release" ? "Why it is usable (e.g. re-test passed on 12 Oct)" : "Why it is scrapped (e.g. water damage, beyond use)"}
        confirmLabel={dialog?.type === "release" ? "Release" : "Scrap"}
        colorScheme={dialog?.type === "release" ? "green" : "red"}
        onConfirm={confirm}
        onClose={() => setDialog(null)}
      >
        {dialog?.type === "release" && (
          <Box mb={3}>
            <Text fontSize="xs" mb={1}>Release into bin</Text>
            <Select size="sm" value={dialog.toLocation} onChange={(e) => setDialog((d) => ({ ...d, toLocation: e.target.value }))} placeholder={locations.isLoading ? "Loading bins…" : "Choose a bin"}>
              {bins.map((l) => <option key={l._id} value={l._id}>{l.fullName || l.locationCode}</option>)}
            </Select>
          </Box>
        )}
      </ReasonDialog>
    </Box>
  );
}
