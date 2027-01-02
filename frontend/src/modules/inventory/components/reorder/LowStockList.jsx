/**
 * The Low stock list on the one MR page (owner 2026-11-11): what is bought for stock, not for a job. An item at or below
 * its reorder level, and an item bought for stock (common stock: inks, glue, the Floor tick or its Buying Type) that
 * approved jobs need more of than stock and what is coming can give. Each row: free stock, coming, what approved MRs
 * ask, projected, and the suggested quantity (its reorder quantity, rounded to its pack and MOQ, by the server).
 * Ticked, Create MR for stock makes ONE draft MR for stock (purpose: reorder level) with those lines, and opens it to be
 * checked and submitted: it goes to Review as any MR, and its goods, received, are free stock the jobs then hold by
 * their need date.
 *
 *   <LowStockList onBack={() => …} />
 */
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Badge, Box, Button, Checkbox, FormControl, FormLabel, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent,
  ModalFooter, ModalHeader, ModalOverlay, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { reorderService } from "../../../../api/services/inventoryModule.service";
import { getErrorMessage } from "../../../../api/query";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { formatNumber } from "../../../../shared/doc";
import { companyTimeZone } from "../../../../utils/companyTime";
import { useFormDefaults } from "../../../../hooks/useFormDefaults";
// The rows of a list answer: the one reader of every answer shape
import { rowsOf } from "../../../../api/rows";

const qty = (n, unit) => `${formatNumber(Number(n) || 0)} ${unit || ""}`.trim();
const inDays = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: companyTimeZone() });

export default function LowStockList({ onBack }) {
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const [rows, setRows] = useState(null);
  const [ticked, setTicked] = useState({});
  const [form, setForm] = useState(null);
  const [departments, setDepartments] = useState([]);
  const [busy, setBusy] = useState(false);
  // The MR's required date: today plus a supplier's usual days (setting stock.default_lead_days; was a typed 7)
  const formDefaults = useFormDefaults();

  useEffect(() => {
    let live = true;
    reorderService.getLow().then((res) => { if (live) setRows(rowsOf(res)); }).catch((err) => { if (live) { setRows([]); showError("Low stock", getErrorMessage(err, "Could not load the low stock list")); } });
    apiClient.get("/department").then((res) => { if (live) setDepartments((Array.isArray(res.data) ? res.data : res.data?.data || []).filter((d) => d.status === 1)); }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const chosen = useMemo(() => (rows || []).filter((r) => ticked[r._id] !== undefined), [rows, ticked]);
  const tick = (r) => setTicked((t) => {
    const next = { ...t };
    if (next[r._id] !== undefined) delete next[r._id]; else next[r._id] = String(r.suggestedQty || "");
    return next;
  });

  const create = async () => {
    const lines = chosen.map((r) => ({ itemType: r.itemType, item: r.item, itemName: r.itemName, quantity: Number(ticked[r._id]), unit: r.unit, forJobs: !!r.fromJobs }));
    if (lines.some((l) => !(l.quantity > 0))) return showError("Not made", "Give each ticked item a quantity above 0");
    if (!form.department) return showError("Not made", "Choose the requesting department");
    setBusy(true);
    try {
      const res = await apiClient.post("/inventory/material-requisition", {
        origin: "advance_purchase", purpose: { category: "reorder_level", text: form.reason.trim() || "Low stock" },
        department: form.department, requiredDate: form.requiredDate, items: lines,
      });
      const mr = res?.data?.data ?? res?.data ?? res;
      showSuccess("MR for stock made", `${mr.requisitionNo || "Its MR"} is a draft: check it and submit it for approval`);
      navigate(`/admin/inventory/material-requisition/${mr._id}`);
    } catch (err) {
      showError("Not made", getErrorMessage(err, "Could not make the MR"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Box data-testid="low-stock" p={2}>
      <HStack justify="space-between" mb={2} flexWrap="wrap">
        <HStack>
          <Button size="xs" variant="outline" onClick={onBack}>Back to MRs</Button>
          <Text fontSize="sm" fontWeight="semibold">Low stock</Text>
          <Text fontSize="xs" color="gray.600">Bought for stock, not for a job: at its reorder level, or common stock (inks, glue) jobs need more of than there is</Text>
        </HStack>
        <Button size="xs" colorScheme="blue" isDisabled={!chosen.length} onClick={() => setForm({ department: "", requiredDate: formDefaults?.leadDays != null ? inDays(formDefaults.leadDays) : "", reason: "Low stock" })}>
          {`Create MR for stock${chosen.length ? ` (${chosen.length})` : ""}`}
        </Button>
      </HStack>
      <Box overflowX="auto">
        <Table size="sm">
          <Thead><Tr>{["", "Item", "Why", "Free", "Coming", "Jobs ask", "Projected", "Reorder level", "Buy"].map((h, i) => <Th key={`${h}-${i}`} px={2}>{h}</Th>)}</Tr></Thead>
          <Tbody>
            {(rows || []).map((r) => {
              const p = r.projected || {};
              const coming = (p.onOrder || 0) + (p.inRfq || 0) + (p.requested || 0);
              const on = ticked[r._id] !== undefined;
              return (
                <Tr key={r._id} data-testid={`low-${r.itemCode || r.itemName}`}>
                  <Td px={2}><Checkbox size="sm" aria-label={`Tick ${r.itemName}`} isChecked={on} onChange={() => tick(r)} /></Td>
                  <Td px={2} fontSize="xs"><Text fontWeight="medium">{r.itemName}</Text>{r.itemCode && <Text color="gray.500">{r.itemCode}</Text>}</Td>
                  <Td px={2}>
                    <Badge colorScheme={r.severity === "critical" ? "red" : r.severity === "high" ? "orange" : "yellow"} fontSize="9px">
                      {r.fromJobs ? "Jobs need more" : "At reorder level"}
                    </Badge>
                    {!!r.openReorderMrs?.length && <Text fontSize="10px" color="gray.600">{`Asked on ${r.openReorderMrs.map((m) => m.number).join(", ")}`}</Text>}
                  </Td>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap">{qty(p.freeNow, r.unit)}</Td>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap">{qty(coming, r.unit)}{p.late > 0 && <Text fontSize="10px" color="red.600" data-testid="low-late">{`Late ${qty(p.late, r.unit)} on ${(p.docs?.late || []).map((d) => d.number).join(", ")}`}</Text>}</Td>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap">{qty(p.wantedByApproved, r.unit)}</Td>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap" color={(p.projected || 0) < 0 ? "red.600" : undefined}>{qty(p.projected, r.unit)}</Td>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap">{r.fromJobs ? "—" : qty(r.reorderLevel, r.unit)}</Td>
                  <Td px={2}>
                    {on ? (
                      <HStack spacing={1}>
                        <Input size="xs" type="number" min={0} w="90px" aria-label={`Buy ${r.itemName}`} value={ticked[r._id]} onChange={(e) => setTicked((t) => ({ ...t, [r._id]: e.target.value }))} />
                        <Text fontSize="xs">{r.unit}</Text>
                      </HStack>
                    ) : <Text fontSize="xs">{qty(r.suggestedQty, r.unit)}</Text>}
                  </Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
        {rows && !rows.length && <Text fontSize="sm" color="gray.500" py={3}>Nothing is low: every item is above its reorder level, and stock covers what jobs ask of common stock.</Text>}
        {!rows && <Text fontSize="sm" color="gray.500" py={3}>Loading…</Text>}
      </Box>

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="md">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">Create MR for stock</ModalHeader>
            <ModalCloseButton isDisabled={busy} />
            <ModalBody>
              <Text fontSize="xs" color="gray.600" mb={3}>{`${chosen.length} item${chosen.length === 1 ? "" : "s"}: ${chosen.map((r) => `${r.itemName} ${qty(ticked[r._id], r.unit)}`).join(", ")}. A draft MR is made and opened, to be checked and submitted.`}</Text>
              <FormControl mb={2} data-testid="low-department">
                <FormLabel fontSize="xs">Requesting Department</FormLabel>
                <CustomSelect placeholder="Select Department" value={form.department} onChange={(e) => setForm((f) => ({ ...f, department: e.target.value }))}>
                  {departments.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}
                </CustomSelect>
              </FormControl>
              <FormControl mb={2}>
                <FormLabel fontSize="xs">Required by</FormLabel>
                <Input size="sm" type="date" aria-label="Required by" value={form.requiredDate} onChange={(e) => setForm((f) => ({ ...f, requiredDate: e.target.value }))} />
              </FormControl>
              <FormControl>
                <FormLabel fontSize="xs">Why</FormLabel>
                <Input size="sm" aria-label="Why" value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} />
              </FormControl>
            </ModalBody>
            <ModalFooter>
              <Button size="sm" colorScheme="blue" isLoading={busy} onClick={create}>Make the MR</Button>
            </ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </Box>
  );
}
