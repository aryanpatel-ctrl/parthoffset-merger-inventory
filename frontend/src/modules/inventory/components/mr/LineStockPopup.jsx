import { useEffect, useState } from "react";
import {
  Alert, AlertIcon, Badge, Box, Button, Checkbox, Flex, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import apiClient from "../../../../api/client";
import { qk } from "../../../../api/query";
import { formatDate, formatNumber } from "../../../../shared/doc";
import { usePermission } from "../../../../hooks/usePermission";
import { useCustomToast } from "../../../../hooks/useCustomToast";

const num = (v) => formatNumber(Number(v) || 0);
const STATE = {
  usable: ["green", "Usable"], quarantine: ["red", "Quarantine"], expired: ["red", "Expired"], blocked: ["red", "Blocked"], in_qc: ["orange", "In QC"],
};

function Part({ title, hint, children, testId }) {
  return (
    <Box mb={5} data-testid={testId}>
      <Flex align="baseline" gap={2} mb={1.5}>
        <Text fontSize="sm" fontWeight="700" color="#4C585B" textTransform="uppercase" letterSpacing="0.03em">{title}</Text>
        {hint && <Text fontSize="xs" color="gray.500">{hint}</Text>}
      </Flex>
      {children}
    </Box>
  );
}

function Empty({ children }) {
  return <Text fontSize="sm" color="gray.500" py={1}>{children}</Text>;
}

/**
 * The Stock ▸ popup of an MR line (owner 2026-11-19, the Review page): before deciding, the reviewer sees where the item
 * is (store, location, lot, received, expiry, who holds it, what is free), what is coming in, which other jobs need it
 * and when, and its usage against its reorder level. Reading it holds nothing
 */
export default function LineStockPopup({ mrId, line, onClose }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [fromStock, setFromStock] = useState("");
  // The lots chosen (step 3): key → quantity; none ticked, the oldest first (the store's rule)
  const [picked, setPicked] = useState({});
  const [moving, setMoving] = useState(false);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const lineId = line?._id;
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const queryClient = useQueryClient();
  // The suggestion: what it holds now and what is free, up to what it still needs (the reviewer changes it)
  const suggest = (d) => {
    if (d.line.choice) return String(d.line.choice.fromStock);
    return String(Math.min(d.line.stillToIssue, d.line.holdsNow + d.stock.free));
  };
  const keyOf = (l) => `${l.storageLocationId}|${l.batch}`;
  const show = (d) => {
    setData(d);
    setFromStock(d ? suggest(d) : "");
    setPicked(Object.fromEntries((d?.line.choice?.lots ?? []).map((l) => [keyOf(l), String(l.quantity)])));
  };

  useEffect(() => {
    let live = true;
    setData(null);
    setFailed(null);
    apiClient.get(`/inventory/material-requisition/${mrId}/lines/${lineId}/stock`)
      .then((res) => { if (live) show(res?.data ?? null); })
      .catch((err) => { if (live) setFailed(err?.message || "Could not read the stock"); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mrId, lineId]);

  const u = data?.line?.uom || line?.unit || "";
  // The reviewer decides while the MR is reviewed or approved, the line not rejected and still needing something
  const mayChoose = !!data && hasPermission("materialRequisition_approve") && ["pending_approval", "under_review", "approved"].includes(data.line.mrStatus)
    && data.line.decision !== "rejected" && data.line.stillToIssue > 0;
  const pickedLots = Object.entries(picked).filter(([, q]) => q !== "");
  // Lots ticked: what comes from stock is what they add up to
  const lotTotal = pickedLots.reduce((t, [, q]) => t + (Number(q) || 0), 0);
  const taking = pickedLots.length ? lotTotal : Number(fromStock);
  const valid = (pickedLots.length || fromStock !== "") && Number.isFinite(taking) && taking >= 0 && taking <= (data?.line.stillToIssue ?? 0) + 1e-9;
  const buy = valid ? Math.max(0, (data?.line.stillToIssue ?? 0) - taking) : null;
  const canTake = data ? data.line.holdsNow + data.stock.free : 0;
  // The lots it would come from, oldest first: its own hold's, then the free ones
  const fromLots = (() => {
    if (!data || !valid) return [];
    let left = taking;
    const out = [];
    for (const l of data.stock.lots) {
      if (left <= 1e-9) break;
      const mine = l.heldBy.filter((h) => h.number === data.line.mrNumber).reduce((t, h) => t + h.quantity, 0);
      const q = Math.min(left, mine + l.free);
      if (q > 1e-9) { out.push({ lot: l.batch || l.location, quantity: q }); left -= q; }
    }
    return out;
  })();
  const refreshPage = () => queryClient.invalidateQueries({ queryKey: qk.inventory.mr.detail(mrId) });
  const useThis = async () => {
    setBusy(true);
    try {
      const lots = pickedLots.map(([key, q]) => {
        const [storageLocationId, batch] = key.split("|");
        return { storageLocationId, batch, quantity: Number(q) };
      });
      const res = await apiClient.put(`/inventory/material-requisition/${mrId}/lines/${lineId}/stock-choice`, { fromStock: taking, lots });
      show(res?.data ?? null);
      showSuccess("Saved", res?.message || "Your choice is saved");
      await refreshPage();
      onClose();
    } catch (err) {
      showError("Not saved", err?.message || "Your choice could not be saved");
    } finally {
      setBusy(false);
    }
  };
  const moveHold = async () => {
    setBusy(true);
    try {
      await apiClient.post(`/inventory/material-requisition/${mrId}/move-hold`, { lineId, reason: why });
      showSuccess("Hold moved", "This item gets the stock first");
      setMoving(false);
      setWhy("");
      const res = await apiClient.get(`/inventory/material-requisition/${mrId}/lines/${lineId}/stock`);
      show(res?.data ?? null);
      await refreshPage();
    } catch (err) {
      showError("Not moved", err?.message || "The hold could not be moved");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal isOpen onClose={onClose} size="5xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="line-stock-popup">
        <ModalHeader pb={1}>
          <Text fontSize="md">{data?.line?.itemName || line?.itemName}</Text>
          {data && (
            <Text fontSize="sm" fontWeight="normal" color="gray.600" data-testid="line-stock-head">
              {[data.line.mrNumber, data.line.job].filter(Boolean).join(" / ")} · Needed: <b>{num(data.line.stillToIssue)} {u}</b>
              {data.line.needBy ? ` by ${formatDate(data.line.needBy)}` : ""}{data.line.holdsNow > 0 ? ` · holds ${num(data.line.holdsNow)} ${u} now` : ""}
            </Text>
          )}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {failed && <Alert status="error" borderRadius="md"><AlertIcon />{failed}</Alert>}
          {!data && !failed && <Spinner size="sm" />}
          {data && (
            <>
              <SimpleGrid columns={{ base: 2, md: 4 }} spacing={3} mb={5} data-testid="line-stock-totals">
                {[["In stock", data.stock.onHand], ["Held for jobs", data.stock.held], ["Free now", data.stock.free], ["Coming in", data.coming.purchaseOrders.reduce((t, p) => t + p.quantity, 0) + data.coming.inQc.reduce((t, l) => t + l.quantity, 0)]].map(([label, value]) => (
                  <Box key={label} border="1px solid" borderColor="gray.200" borderRadius="md" px={3} py={2}>
                    <Text fontSize="xs" color="gray.500">{label}</Text>
                    <Text fontSize="lg" fontWeight="700" color={label === "Free now" ? (value > 0 ? "green.600" : "orange.600") : "gray.800"}>{num(value)} <Text as="span" fontSize="xs" fontWeight="normal">{u}</Text></Text>
                  </Box>
                ))}
              </SimpleGrid>

              <Part title="1. In stock now" hint="by store and lot, oldest first" testId="line-stock-lots">
                {!data.stock.lots.length ? <Empty>None of it in stock at this plant.</Empty> : (
                  <Box overflowX="auto">
                    <Table size="sm">
                      <Thead bg="#E8F0FE"><Tr><Th>Store › Location</Th><Th>Lot / Batch</Th><Th>Received</Th><Th>Expiry</Th><Th isNumeric>Qty</Th><Th>Held by</Th><Th isNumeric>Free</Th></Tr></Thead>
                      <Tbody>
                        {data.stock.lots.map((l) => {
                          const [color, word] = STATE[l.state] ?? ["gray", l.state];
                          return (
                            <Tr key={l.lotId} data-testid="line-stock-lot">
                              <Td>{l.location}{l.locationKind === "production" ? <Badge ml={2} colorScheme="purple" variant="subtle">Floor</Badge> : null}</Td>
                              <Td>{l.batch || "-"}{l.state !== "usable" && <Badge ml={2} colorScheme={color} variant="subtle">{word}</Badge>}</Td>
                              <Td>{l.receivedOn ? formatDate(l.receivedOn) : "-"}</Td>
                              <Td>{l.expiryDate ? formatDate(l.expiryDate) : "-"}</Td>
                              <Td isNumeric>{num(l.quantity)}</Td>
                              <Td fontSize="xs">
                                {!l.heldBy.length ? "-" : l.heldBy.map((h, i) => (
                                  <Text as="span" key={`${h.number}-${i}`} fontWeight={h.number === data.line.mrNumber ? "700" : "normal"} color={h.number === data.line.mrNumber ? "blue.700" : undefined}>
                                    {i ? ", " : ""}{`${h.number === data.line.mrNumber ? "This job" : h.number} ${num(h.quantity)}${h.own ? " (bought for it)" : ""}`}
                                  </Text>
                                ))}
                              </Td>
                              <Td isNumeric fontWeight="600" color={l.free > 0 ? "green.600" : "gray.400"}>{num(l.free)}</Td>
                            </Tr>
                          );
                        })}
                      </Tbody>
                    </Table>
                  </Box>
                )}
              </Part>

              <Part title="2. Coming in" testId="line-stock-coming">
                {!data.coming.purchaseOrders.length && !data.coming.inQc.length && !data.coming.rfqs.length ? <Empty>Nothing ordered or in QC.</Empty> : (
                  <Table size="sm">
                    <Tbody>
                      {data.coming.purchaseOrders.map((p) => <Tr key={p.id}><Td w="40%">{p.number}</Td><Td isNumeric>{num(p.quantity)} {u}</Td><Td>{p.dueOn ? `due ${formatDate(p.dueOn)}` : "ordered"}</Td></Tr>)}
                      {data.coming.inQc.map((l) => <Tr key={`${l.batch}-${l.location}`}><Td>{`Received, in QC${l.batch ? ` · lot ${l.batch}` : ""}`}</Td><Td isNumeric>{num(l.quantity)} {u}</Td><Td>{l.receivedOn ? `received ${formatDate(l.receivedOn)}` : ""}</Td></Tr>)}
                      {data.coming.rfqs.map((r) => <Tr key={r.id}><Td>{r.number}</Td><Td isNumeric>{num(r.quantity)} {u}</Td><Td>asked suppliers (RFQ)</Td></Tr>)}
                    </Tbody>
                  </Table>
                )}
              </Part>

              <Part title="3. Other jobs needing it" testId="line-stock-others">
                {!data.otherJobs.length ? <Empty>No other job needs it.</Empty> : (
                  <Table size="sm">
                    <Thead><Tr><Th>MR</Th><Th>Job</Th><Th isNumeric>Qty</Th><Th>Need date</Th><Th /></Tr></Thead>
                    <Tbody>
                      {data.otherJobs.map((o) => (
                        <Tr key={`${o.mrId}-${o.state}`} data-testid="line-stock-other">
                          <Td>{o.number}</Td><Td>{o.job || "-"}</Td><Td isNumeric>{num(o.quantity)} {u}</Td>
                          <Td>{o.needBy ? formatDate(o.needBy) : "-"}{o.earlier && <Badge ml={2} colorScheme="orange" variant="subtle">earlier than this job</Badge>}</Td>
                          <Td fontSize="xs" color="gray.600">{o.state === "holds" ? "holds it now" : "waiting for review"}</Td>
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                )}
              </Part>

              <Part title="4. Usage" testId="line-stock-usage">
                <SimpleGrid columns={{ base: 1, md: 3 }} spacing={2} fontSize="sm">
                  <Text>Used last 30 days: <b>{num(data.usage.last30)} {u}</b></Text>
                  <Text>Used last 90 days: <b>{num(data.usage.last90)} {u}</b></Text>
                  <Text>Reorder level: <b>{data.usage.reorderLevel === null || data.usage.reorderLevel === undefined ? "not set" : `${num(data.usage.reorderLevel)} ${u}`}</b></Text>
                </SimpleGrid>
                {data.usage.wouldTake > 0 && (
                  <Alert status={data.usage.belowReorder ? "warning" : "info"} variant="subtle" borderRadius="md" mt={2} py={2} fontSize="sm" data-testid="line-stock-after">
                    <AlertIcon />
                    {`If this job takes ${num(data.usage.wouldTake)} ${u} from stock, ${num(data.usage.freeAfter)} ${u} stay free`}{data.usage.belowReorder ? ": below the reorder level" : ""}.
                  </Alert>
                )}
              </Part>
              {mayChoose && (
                <Part title="5. Your decision" hint="nothing is held until the item is approved" testId="line-stock-choice">
                  <Box border="1px solid" borderColor="blue.100" bg="blue.50" borderRadius="md" p={3}>
                    <HStack spacing={3} wrap="wrap" mb={2}>
                      <Text fontSize="sm" fontWeight="600" w="9rem">Take from stock</Text>
                      <Input size="sm" w="120px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label="Take from stock" value={pickedLots.length ? String(lotTotal) : fromStock}
                        isReadOnly={pickedLots.length > 0} title={pickedLots.length ? "The lots ticked add up to this" : undefined} onChange={(e) => setFromStock(e.target.value)} />
                      <Text fontSize="sm">{u}</Text>
                      <Text fontSize="xs" color="gray.600">{`(free for it now: ${num(canTake)} ${u})`}</Text>
                    </HStack>
                    {valid && !pickedLots.length && fromLots.length > 0 && (
                      <Text fontSize="xs" color="gray.600" ml={{ md: "9.75rem" }} mb={2} data-testid="line-stock-from-lots">
                        {`From: ${fromLots.map((f) => `${f.lot} ${num(f.quantity)}`).join(", ")} (oldest first, or tick the lots below)`}
                      </Text>
                    )}
                    {data.stock.lots.some((l) => l.state === "usable") && (
                      <Box ml={{ md: "9.75rem" }} mb={2} data-testid="line-stock-pick-lots">
                        <Text fontSize="xs" fontWeight="600" color="gray.700" mb={1}>From lots</Text>
                        {data.stock.lots.filter((l) => l.state === "usable").map((l) => {
                          const k = keyOf(l);
                          const mine = l.heldBy.filter((h) => h.number === data.line.mrNumber).reduce((t, h) => t + h.quantity, 0);
                          const room = mine + l.free;
                          const on = picked[k] !== undefined;
                          const name = `${l.location}${l.batch ? ` · ${l.batch}` : ""}`;
                          return (
                            <HStack key={k} spacing={2} mb={1}>
                              <Checkbox size="sm" isChecked={on} isDisabled={!on && room <= 0}
                                onChange={(e) => setPicked((p) => {
                                  const next = { ...p };
                                  if (e.target.checked) next[k] = String(Math.min(room, Math.max(0, data.line.stillToIssue - lotTotal)));
                                  else delete next[k];
                                  return next;
                                })}>
                                <Text fontSize="xs">{name}</Text>
                              </Checkbox>
                              {on && <Input size="xs" w="90px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label={`From ${name}`} value={picked[k]} onChange={(e) => setPicked((p) => ({ ...p, [k]: e.target.value }))} />}
                              <Text fontSize="2xs" color="gray.500">{`free for it ${num(room)} ${u}`}{l.heldBy.some((h) => h.number !== data.line.mrNumber) ? " · another job holds some" : ""}</Text>
                            </HStack>
                          );
                        })}
                      </Box>
                    )}
                    <HStack spacing={3} mb={2}>
                      <Text fontSize="sm" fontWeight="600" w="9rem">Buy (send to RFQ)</Text>
                      <Text fontSize="sm" fontWeight="700" data-testid="line-stock-buy">{buy === null ? "-" : `${num(buy)} ${u}`}</Text>
                    </HStack>
                    {!valid && fromStock !== "" && <Text fontSize="xs" color="red.600">{`From 0 to ${num(data.line.stillToIssue)} ${u}.`}</Text>}
                    {valid && taking > canTake + 1e-9 && (
                      <Text fontSize="xs" color="orange.700" data-testid="line-stock-more-than-free">{`Only ${num(canTake)} ${u} is free for it now: approving is refused unless more is free then, or it is taken ahead of other jobs.`}</Text>
                    )}
                    <Text fontSize="xs" color="gray.600" mt={1}>{`Total: ${valid ? num(taking) : "-"} + ${buy === null ? "-" : num(buy)} = ${num(data.line.stillToIssue)} ${u}`}</Text>
                    {data.line.mayMoveHold && data.otherJobs.some((o) => o.state === "holds") && (
                      <Box mt={3} pt={2} borderTop="1px dashed" borderColor="blue.200">
                        {!moving ? (
                          <Button size="xs" variant="link" colorScheme="orange" onClick={() => setMoving(true)}>Take it ahead of other jobs (Move hold)…</Button>
                        ) : (
                          <HStack spacing={2} wrap="wrap">
                            <Input size="sm" w="320px" bg="white" placeholder="Why (e.g. urgent order for the client)" aria-label="Why move the hold" value={why} onChange={(e) => setWhy(e.target.value)} />
                            <Button size="sm" colorScheme="orange" isLoading={busy} isDisabled={why.trim().length < 3} onClick={moveHold}>Move hold</Button>
                            <Button size="sm" variant="ghost" onClick={() => setMoving(false)}>Not now</Button>
                          </HStack>
                        )}
                      </Box>
                    )}
                  </Box>
                </Part>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="outline" onClick={onClose}>{mayChoose ? "Cancel" : "Close"}</Button>
          {mayChoose && <Button size="sm" colorScheme="blue" onClick={useThis} isLoading={busy} isDisabled={!valid}>Use this</Button>}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
