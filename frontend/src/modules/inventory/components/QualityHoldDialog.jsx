import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Box, FormControl, FormErrorMessage, FormLabel, Input, Radio, RadioGroup, Stack, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { inventoryStockService } from "../../../api/services/inventoryModule.service";
import ErpDialog from "../../../shared/erp/ErpDialog";
import { useDocAction } from "../../../shared/doc/useFlowDoc";

const MIN = 5;

/**
 * Create Quality Hold (owner 2026-12-21, plan.txt step 25): the batch found bad (given by the Batch Trace page, or
 * searched here), where it was found and what was found. Saved as a draft; its page places the hold
 */
export default function QualityHoldDialog({ isOpen, onClose, item = null, batch = "" }) {
  const navigate = useNavigate();
  const { busy, act } = useDocAction();
  const [q, setQ] = useState("");
  const [found, setFound] = useState([]);
  const [pick, setPick] = useState(null);
  const [foundAt, setFoundAt] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!isOpen) return;
    setQ(""); setFound([]); setFoundAt(""); setReason("");
    setPick(item && batch ? { item: item._id, itemName: item.itemName, batch } : null);
  }, [isOpen, item, batch]);
  useEffect(() => {
    if (item || q.trim().length < 2) { setFound([]); return undefined; }
    const ask = new AbortController();
    const t = setTimeout(() => {
      inventoryStockService.searchBatchTrace(q.trim(), { signal: ask.signal }).then((res) => setFound(res?.data?.batches ?? [])).catch(() => setFound([]));
    }, 250);
    return () => { clearTimeout(t); ask.abort(); };
  }, [q, item]);

  const problems = [!pick ? "Choose the batch" : "", reason.trim().length < MIN ? `Say what was found (at least ${MIN} characters)` : ""].filter(Boolean);
  const save = async () => {
    const res = await act(() => apiClient.post("/quality-hold", { item: pick.item, batch: pick.batch, foundAt: foundAt.trim(), reason: reason.trim() }),
      { title: "Quality Hold made", message: `A draft for batch ${pick.batch}: Place hold blocks it wherever it is` }, "Not made");
    if (res?.data?._id) { onClose(); navigate(`/admin/inventory/quality-hold/${res.data._id}`); }
  };

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title="New Quality Hold" saveLabel="Create" busy={busy} problems={problems} onSave={save} testId="qh-new"
      prompt="A draft: Place hold on its page blocks the batch wherever it is (store, floor, jobs, job workers).">
      {(tried) => (
        <Stack spacing={4}>
          <FormControl isRequired isInvalid={tried && !pick}>
            <FormLabel fontSize="sm">Batch</FormLabel>
            {item ? <Text fontSize="sm" fontWeight="600" data-testid="qh-new-batch">{`${pick?.batch ?? batch} · ${item.itemName}`}</Text> : (
              <>
                <Input size="sm" placeholder="Our batch, the supplier's batch or a GRN number" value={q} onChange={(e) => setQ(e.target.value)} data-testid="qh-new-search" />
                {found.length > 0 && (
                  <RadioGroup mt={2} value={pick ? `${pick.item}|${pick.batch}` : ""} onChange={(v) => setPick(found.find((b) => `${b.item}|${b.batch}` === v) ?? null)}>
                    <Stack spacing={1} maxH="180px" overflowY="auto" border="1px solid" borderColor="border.default" borderRadius="md" p={2}>
                      {found.map((b) => (
                        <Radio key={`${b.item}|${b.batch}`} value={`${b.item}|${b.batch}`} size="sm">
                          <Text as="span" fontSize="sm">{`${b.batch} · ${b.itemName}`}</Text>
                          {(b.supplierBatch || b.grnNumber) && <Text as="span" fontSize="xs" color="fg.subtle">{` (${[b.supplierBatch ? `supplier's ${b.supplierBatch}` : "", b.grnNumber].filter(Boolean).join(", ")})`}</Text>}
                        </Radio>
                      ))}
                    </Stack>
                  </RadioGroup>
                )}
                <FormErrorMessage>Choose the batch</FormErrorMessage>
              </>
            )}
          </FormControl>
          <FormControl>
            <FormLabel fontSize="sm">Where it was found</FormLabel>
            <Input size="sm" maxLength={200} placeholder="Printing on JC-…, the store, a customer complaint" value={foundAt} onChange={(e) => setFoundAt(e.target.value)} data-testid="qh-new-found-at" />
          </FormControl>
          <FormControl isRequired isInvalid={tried && reason.trim().length < MIN}>
            <FormLabel fontSize="sm">What was found</FormLabel>
            <Textarea size="sm" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="qh-new-reason" />
            <FormErrorMessage>{`At least ${MIN} characters`}</FormErrorMessage>
          </FormControl>
          <Box />
        </Stack>
      )}
    </ErpDialog>
  );
}
