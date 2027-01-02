import { useEffect, useMemo, useState } from "react";
import {
  Badge, Box, Button, Flex, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Spinner, Text,
} from "@chakra-ui/react";
import { useQueryClient } from "@tanstack/react-query";
import { materialRequisitionService } from "../../../../api/services/inventoryModule.service";
import { getErrorMessage, qk } from "../../../../api/query";
import { formatDate, formatNumber } from "../../../../shared/doc";
import { usePermission } from "../../../../hooks/usePermission";
import { useCustomToast } from "../../../../hooks/useCustomToast";

const num = (v) => formatNumber(Number(v) || 0);
const n3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
const isNum = (v) => v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v));

function Figure({ label, value, unit, tone = "gray.800", testId }) {
  return (
    <Box border="1px solid" borderColor="gray.200" borderRadius="md" px={3} py={2} data-testid={testId}>
      <Text fontSize="xs" color="gray.500">{label}</Text>
      <Text fontSize="lg" fontWeight="700" color={tone}>{num(value)} <Text as="span" fontSize="xs" fontWeight="normal">{unit}</Text></Text>
    </Box>
  );
}

/**
 * The Stock ▸ popup of an MR line (owner 2026-11-19; made simple 2026-11-23): this item's stock in the store and the
 * line's decision, nothing of other jobs. The reviewer approves so much of what was asked (800 of 1000: enough for the
 * job), takes so much from stock and buys the rest (sent for RFQ); the two always add up to what is approved. Every
 * figure is checked as it is typed and again by the server; Use this saves it and sets the line's decision on the
 * Review page (onChosen). Reading it holds nothing: approving the line does
 */
export default function LineStockPopup({ mrId, line, onClose, onChosen = null }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(null);
  const [approve, setApprove] = useState("");
  const [fromStock, setFromStock] = useState("");
  const [buy, setBuy] = useState("");
  const [reasonId, setReasonId] = useState("");
  const [note, setNote] = useState("");
  // Other papers of the same Paper Type taken instead (owner 2026-11-23): itemId → quantity, and why
  const [alts, setAlts] = useState({});
  const [altReasonId, setAltReasonId] = useState("");
  const [altNote, setAltNote] = useState("");
  // Coming in (owner 2026-11-23): per incoming part, the quantity to take; why, when it is another job's
  const [takes, setTakes] = useState({});
  const [takeReasonId, setTakeReasonId] = useState("");
  const [takeNote, setTakeNote] = useState("");
  const [taking, setTaking] = useState(null);
  const [moving, setMoving] = useState(false);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const lineId = line?._id;
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const queryClient = useQueryClient();

  // What it starts with: the choice saved, else all it needs approved, from stock as far as it is free, the rest bought
  const show = (d) => {
    setData(d);
    if (!d) return;
    const approved = d.line.choice?.approvedQty ?? d.line.approvedQty;
    const taken = Object.fromEntries((d.line.choice?.alternatives ?? []).map((a) => [String(a.itemId), String(a.quantity)]));
    setAlts(taken);
    const takenTotal = n3(Object.values(taken).reduce((t, q) => t + (Number(q) || 0), 0));
    const need = n3(Math.max(0, approved - d.line.issued - takenTotal));
    const stock = d.line.choice ? d.line.choice.fromStock : Math.min(need, d.stock.freeToTake);
    setApprove(String(approved));
    setFromStock(String(n3(stock)));
    setBuy(String(n3(need - stock)));
  };

  useEffect(() => {
    let live = true;
    setData(null);
    setFailed(null);
    materialRequisitionService.getLineStock(mrId, lineId)
      .then((res) => { if (live) show(res?.data ?? null); })
      .catch((err) => { if (live) setFailed(getErrorMessage(err, "Could not read the stock")); });
    return () => { live = false; };
  }, [mrId, lineId]);

  const u = data?.line?.uom || line?.unit || "";
  // The reviewer decides while the MR is reviewed or approved and the line is not rejected
  const mayChoose = !!data && hasPermission("materialRequisition_approve") && ["pending_approval", "under_review", "approved"].includes(data.line.mrStatus)
    && data.line.decision !== "rejected";
  const approved = isNum(approve) ? n3(approve) : null;
  const altTotal = n3(Object.values(alts).reduce((t, q) => t + (Number(q) || 0), 0));
  // What this paper itself still needs: what is approved less what is issued and what the other papers give
  const need = approved === null || !data ? null : n3(approved - data.line.issued - altTotal);
  const altReasons = data?.altReasons ?? [];
  const altReason = altReasons.find((r) => r.code === altReasonId);
  const papers = useMemo(() => data?.otherPapers?.papers ?? [], [data]);
  const cut = !!data && approved !== null && approved < data.line.asked - 1e-9;
  const reasons = data?.cutReasons ?? [];
  const reason = reasons.find((r) => r.code === reasonId);

  // Approve changed: what comes from stock stays as far as it can, the rest is bought (they always add up)
  const onApprove = (v) => {
    setApprove(v);
    if (!isNum(v) || !data) return;
    const nd = n3(Math.max(0, Number(v) - data.line.issued - altTotal));
    const s = Math.min(isNum(fromStock) ? Number(fromStock) : 0, nd);
    setFromStock(String(n3(s)));
    setBuy(String(n3(nd - s)));
  };
  const onStock = (v) => {
    setFromStock(v);
    if (isNum(v) && need !== null) setBuy(String(n3(Math.max(0, need - Number(v)))));
  };
  // Another paper's quantity changed: this paper's own part follows (buy first, then from stock)
  const onAlt = (itemId, v) => {
    const next = { ...alts, [itemId]: v };
    if (v === "") delete next[itemId];
    setAlts(next);
    if (approved === null || !data) return;
    const own = n3(approved - data.line.issued - Object.values(next).reduce((t, q) => t + (Number(q) || 0), 0));
    const s = Math.min(isNum(fromStock) ? Number(fromStock) : 0, Math.max(0, own));
    setFromStock(String(n3(s)));
    setBuy(String(n3(Math.max(0, own - s))));
  };
  const onBuy = (v) => {
    setBuy(v);
    if (isNum(v) && need !== null) setFromStock(String(n3(Math.max(0, need - Number(v)))));
  };

  // Every check the server makes, in words, before Use this (the server checks them again)
  const problems = useMemo(() => {
    if (!data) return [];
    const out = [];
    const l = data.line;
    if (approved === null || approved <= 0) out.push("Approve: a quantity more than 0 (to approve none of it, reject it)");
    else {
      if (approved > l.asked + 1e-9) out.push(`Approve: no more than the ${num(l.asked)} ${u} asked (for more, change the MR or raise a supplementary MR)`);
      if (approved < l.issued - 1e-9) out.push(`Approve: ${num(l.issued)} ${u} is issued already: no less than that`);
    }
    if (!isNum(fromStock) || Number(fromStock) < 0) out.push("From stock: a number, 0 or more");
    if (!isNum(buy) || Number(buy) < 0) out.push("Buy: a number, 0 or more");
    if (need !== null && need < -1e-9) out.push(`The other papers come to ${num(altTotal)} ${u}: more than the ${num(approved)} approved`);
    else if (need !== null && isNum(fromStock) && isNum(buy) && Math.abs(Number(fromStock) + Number(buy) - need) > 1e-6) out.push(`From stock + ${altTotal ? "Other papers + " : ""}Buy must come to ${num(need + altTotal)} ${u} (what it still needs at ${num(approved)} approved)`);
    for (const [id, q] of Object.entries(alts)) {
      const p = papers.find((x) => String(x.itemId) === id);
      if (!isNum(q) || Number(q) < 0) out.push(`${p?.name ?? "Other paper"}: a number, 0 or more`);
      else if (p && Number(q) > p.freeToTake + 1e-9) out.push(`${p.name}: only ${num(p.freeToTake)} ${p.uom} is free to take`);
    }
    if (altTotal > 0 && !altReason) out.push("Why another paper? Choose a reason");
    if (altTotal > 0 && altReason?.needsNote && altNote.trim().length < 3) out.push(`"${altReason.label}" needs a note`);
    if (isNum(fromStock) && Number(fromStock) > data.stock.freeToTake + 1e-9) out.push(`From stock: only ${num(data.stock.freeToTake)} ${u} is free to take now: buy the rest`);
    if (isNum(buy) && Number(buy) < l.buying - 1e-9) out.push(`Buy: ${num(l.buying)} ${u} is in an RFQ or on order already: buy at least that (undo the RFQ to buy less)`);
    if (cut && !reason) out.push(`Why ${num(approved)} of the ${num(l.asked)} ${u} asked? Choose a reason`);
    if (cut && reason?.needsNote && note.trim().length < 3) out.push(`"${reason.label}" needs a note`);
    if (l.approvedFixed && approved !== null && Math.abs(approved - l.approvedQty) > 1e-9) out.push(`It is approved for ${num(l.approvedQty)} ${u} already: change that with Edit decisions`);
    return out;
  }, [data, approved, fromStock, buy, need, cut, reason, note, u, alts, altTotal, papers, altReason, altNote]);

  const refreshPage = () => queryClient.invalidateQueries({ queryKey: qk.inventory.mr.detail(mrId) });
  // Incoming material taken for this line: saved at once (the other job is told), the popup read again
  const partKey = (p) => `${p.poLineId}|${p.holderLineId || "free"}`;
  const takeReason = (data?.takeReasons ?? []).find((r) => r.code === takeReasonId);
  const takeIncoming = async (p) => {
    const q = Number(takes[partKey(p)]);
    if (!(q > 0)) return showError("Not taken", "Type how much to take");
    if (q > p.quantity + 1e-9) return showError("Not taken", `Only ${num(p.quantity)} ${u} of ${p.poNumber || "that PO"} is there to take`);
    if (!p.free && !takeReason) return showError("Not taken", `Say why it is taken from ${p.holder?.job || p.holder?.mrNumber}`);
    if (!p.free && takeReason?.needsNote && takeNote.trim().length < 3) return showError("Not taken", `"${takeReason.label}" needs a note`);
    setTaking(partKey(p));
    try {
      const res = await materialRequisitionService.takeIncoming(mrId, lineId, {
        poLineId: p.poLineId, holderLineId: p.holderLineId || null, quantity: q, ...(p.free ? {} : { reasonId: takeReasonId, note: takeNote }),
      });
      showSuccess("Taken", res?.message || "Taken for this job");
      setTakes((t) => { const n = { ...t }; delete n[partKey(p)]; return n; });
      show(res?.data ?? null);
      await refreshPage();
    } catch (err) {
      showError("Not taken", getErrorMessage(err, "The incoming material could not be taken"));
    } finally {
      setTaking(null);
    }
  };
  const useThis = async () => {
    if (problems.length) return;
    setBusy(true);
    try {
      const res = await materialRequisitionService.setStockChoice(mrId, lineId, {
        approvedQty: approved, fromStock: Number(fromStock), buy: Number(buy), lots: [], ...(cut ? { reasonId, note } : {}),
        alternatives: Object.entries(alts).filter(([, q]) => Number(q) > 0).map(([itemId, q]) => ({ itemId, quantity: Number(q) })),
        ...(altTotal > 0 ? { altReasonId, altNote } : {}),
      });
      const saved = res?.data?.saved;
      // The line's decision on the Review page follows: approved for what was chosen, with why when less
      // This line approved for its own part (the other papers are lines of their own, following it), with why when less
      const own = n3(approved - altTotal);
      if (onChosen && !data.line.approvedFixed) onChosen(String(lineId), { decision: "approved", approvedQty: own, reason: own < data.line.asked - 1e-9 ? (saved?.reason ?? reason?.label ?? "") : "" });
      showSuccess("Saved", res?.message || "Your choice is saved");
      await refreshPage();
      onClose();
    } catch (err) {
      showError("Not saved", getErrorMessage(err, "Your choice could not be saved"));
    } finally {
      setBusy(false);
    }
  };
  const moveHold = async () => {
    setBusy(true);
    try {
      await materialRequisitionService.moveHold(mrId, { lineId, reason: why });
      showSuccess("Hold moved", "This item gets the stock first");
      setMoving(false);
      setWhy("");
      const res = await materialRequisitionService.getLineStock(mrId, lineId);
      show(res?.data ?? null);
      await refreshPage();
    } catch (err) {
      showError("Not moved", getErrorMessage(err, "The hold could not be moved"));
    } finally {
      setBusy(false);
    }
  };

  const row = { fontSize: "sm", fontWeight: "600", w: "9.5rem" };
  return (
    <Modal isOpen onClose={onClose} size="3xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent data-testid="line-stock-popup">
        <ModalHeader pb={1}>
          <Text fontSize="md">{data?.line?.itemName || line?.itemName}</Text>
          {data && (
            <Text fontSize="sm" fontWeight="normal" color="gray.600" data-testid="line-stock-head">
              {`${data.line.mrNumber}${data.line.job ? ` · ${data.line.job}` : ""} · asked ${num(data.line.asked)} ${u}${data.line.needBy ? ` · needed by ${formatDate(data.line.needBy)}` : ""}`}
              {data.line.issued > 0 ? ` · ${num(data.line.issued)} ${u} issued` : ""}
              {data.line.buying > 0 ? ` · ${num(data.line.buying)} ${u} in RFQ / on order` : ""}
            </Text>
          )}
        </ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {!data && !failed && <Flex justify="center" py={10}><Spinner /></Flex>}
          {failed && <Text color="red.600">{failed}</Text>}
          {data && (
            <>
              {/* This item in the store: how much there is and how much of it this line can take (no other jobs shown) */}
              <SimpleGrid columns={{ base: 1, sm: 3 }} spacing={3} mb={5} data-testid="line-stock-totals">
                <Figure label="In the store" value={data.stock.inStore} unit={u} testId="line-stock-in-store" />
                <Figure label="Free to take for this line" value={data.stock.freeToTake} unit={u} tone={data.stock.freeToTake > 0 ? "green.600" : "orange.600"} testId="line-stock-free" />
                <Figure label="It holds now" value={data.line.holdsNow} unit={u} testId="line-stock-holds" />
              </SimpleGrid>
              {data.line.stockSection === "floor" && (
                <Text fontSize="xs" color="purple.700" mb={3}>A floor item: used on the Production Floor (the store tops the floor up).</Text>
              )}

              {mayChoose ? (
                <Box border="1px solid" borderColor="blue.100" bg="blue.50" borderRadius="md" p={3} data-testid="line-stock-choice">
                  <HStack spacing={3} mb={2}>
                    <Text {...row}>Approve</Text>
                    <Input size="sm" w="120px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label="Approve" data-testid="line-stock-approve"
                      value={approve} isReadOnly={data.line.approvedFixed} onChange={(e) => onApprove(e.target.value)} />
                    <Text fontSize="sm">{`${u} of ${num(data.line.asked)} asked`}</Text>
                  </HStack>
                  {cut && (
                    <HStack spacing={3} mb={2} align="start" data-testid="line-stock-reason">
                      <Text {...row}>Why less</Text>
                      <Select size="sm" w="240px" bg="white" aria-label="Why less" placeholder="Choose a reason" value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
                        {reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                      </Select>
                      {(reason?.needsNote || reasonId) && (
                        <Input size="sm" w="240px" bg="white" aria-label="Note" placeholder={reason?.needsNote ? "Say why (needed)" : "A note (optional)"} value={note} onChange={(e) => setNote(e.target.value)} />
                      )}
                    </HStack>
                  )}
                  <HStack spacing={3} mb={2}>
                    <Text {...row}>From stock</Text>
                    <Input size="sm" w="120px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label="From stock" data-testid="line-stock-from"
                      value={fromStock} onChange={(e) => onStock(e.target.value)} />
                    <Text fontSize="sm">{u}</Text>
                    <Text fontSize="xs" color="gray.600">{`free to take ${num(data.stock.freeToTake)} ${u}`}</Text>
                  </HStack>
                  <HStack spacing={3} mb={2}>
                    <Text {...row}>Buy (send to RFQ)</Text>
                    <Input size="sm" w="120px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label="Buy" data-testid="line-stock-buy"
                      value={buy} onChange={(e) => onBuy(e.target.value)} />
                    <Text fontSize="sm">{u}</Text>
                  </HStack>
                  {papers.length > 0 && (
                    <HStack spacing={3} mb={2}>
                      <Text {...row}>{`Other ${data.otherPapers.paperTypeName || "paper"}`}</Text>
                      <Text fontSize="sm" fontWeight="700" data-testid="line-stock-alt-total">{`${num(altTotal)} ${u}`}</Text>
                      <Text fontSize="xs" color="gray.600">(from the list below)</Text>
                    </HStack>
                  )}
                  <Text fontSize="xs" color="gray.600" data-testid="line-stock-sum">{`${num(fromStock)} from stock + ${altTotal ? `${num(altTotal)} other paper + ` : ""}${num(buy)} bought = ${need === null ? "-" : num(need + altTotal)} ${u}${data.line.issued > 0 ? ` (plus ${num(data.line.issued)} issued)` : ""}`}</Text>

                  {/* Other papers of the same Paper Type in the store (owner 2026-11-23: all FBB for an FBB line), closest first */}
                  {papers.length > 0 && (
                    <Box mt={3} pt={2} borderTop="1px dashed" borderColor="blue.200" data-testid="line-stock-others-paper">
                      <Text fontSize="sm" fontWeight="700" color="#4C585B" mb={1}>{`Other ${data.otherPapers.paperTypeName} in the store`}</Text>
                      <Box overflowX="auto">
                        <Box as="table" w="100%" fontSize="xs">
                          <Box as="thead"><Box as="tr" color="gray.600" textAlign="left">
                            <Box as="th" py={1}>Paper</Box><Box as="th">GSM</Box><Box as="th">Size</Box><Box as="th">Mill</Box><Box as="th" textAlign="right">Free</Box><Box as="th" textAlign="right">Take</Box>
                          </Box></Box>
                          <Box as="tbody">
                            {papers.map((p) => (
                              <Box as="tr" key={p.itemId} data-testid="line-stock-other-paper">
                                <Box as="td" py={1}>{p.name}</Box>
                                <Box as="td">{p.gsm ?? "-"}</Box>
                                <Box as="td">{p.widthIn && p.lengthIn ? `${p.widthIn} × ${p.lengthIn}` : "-"}</Box>
                                <Box as="td">{p.mill || "-"}</Box>
                                <Box as="td" textAlign="right">{`${num(p.freeToTake)} ${p.uom}`}</Box>
                                <Box as="td" textAlign="right">
                                  <Input size="xs" w="90px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label={`Take ${p.name}`}
                                    value={alts[String(p.itemId)] ?? ""} isReadOnly={data.line.approvedFixed} onChange={(e) => onAlt(String(p.itemId), e.target.value)} />
                                </Box>
                              </Box>
                            ))}
                          </Box>
                        </Box>
                      </Box>
                      {altTotal > 0 && (
                        <HStack spacing={3} mt={2} align="start" data-testid="line-stock-alt-reason">
                          <Text {...row}>Why another paper</Text>
                          <Select size="sm" w="240px" bg="white" aria-label="Why another paper" placeholder="Choose a reason" value={altReasonId} onChange={(e) => setAltReasonId(e.target.value)}>
                            {altReasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                          </Select>
                          {(altReason?.needsNote || altReasonId) && (
                            <Input size="sm" w="220px" bg="white" aria-label="Another paper note" placeholder={altReason?.needsNote ? "Say why (needed)" : "A note (optional)"} value={altNote} onChange={(e) => setAltNote(e.target.value)} />
                          )}
                        </HStack>
                      )}
                    </Box>
                  )}

                  {/* Coming in (owner 2026-11-23): open POs of this item due soon, by who each part is for; one taken counts as bought for this line */}
                  {(data.comingIn?.parts ?? []).length > 0 && (
                    <Box mt={3} pt={2} borderTop="1px dashed" borderColor="blue.200" data-testid="line-stock-coming-in">
                      <Text fontSize="sm" fontWeight="700" color="#4C585B" mb={1}>{`Coming in (next ${data.comingIn.days} days)`}</Text>
                      <Box as="table" w="100%" fontSize="xs">
                        <Box as="thead"><Box as="tr" color="gray.600" textAlign="left">
                          <Box as="th" py={1}>PO</Box><Box as="th">Due</Box><Box as="th" textAlign="right">Qty</Box><Box as="th">For</Box><Box as="th" textAlign="right">Take</Box><Box as="th" />
                        </Box></Box>
                        <Box as="tbody">
                          {data.comingIn.parts.map((p) => (
                            <Box as="tr" key={partKey(p)} data-testid="line-stock-incoming">
                              <Box as="td" py={1}>{p.poNumber || "Draft PO"}</Box>
                              <Box as="td">{p.dueOn ? formatDate(p.dueOn) : "-"}{p.late && <Badge ml={1} colorScheme="red" variant="subtle">Late</Badge>}</Box>
                              <Box as="td" textAlign="right">{`${num(p.quantity)} ${u}`}</Box>
                              <Box as="td">
                                {p.mine ? <Badge colorScheme="green" variant="subtle">for this job</Badge>
                                  : p.free ? <Badge colorScheme="blue" variant="subtle">free (no job)</Badge>
                                    : (
                                      <Text as="span">
                                        {`${p.holder?.job || p.holder?.mrNumber}${p.holder?.needBy ? ` · needed ${formatDate(p.holder.needBy)}` : ""}${p.holder?.urgency && p.holder.urgency !== "normal" ? ` · ${p.holder.urgency}` : ""}`}
                                        {p.moreUrgent ? <Badge ml={1} colorScheme="orange" variant="subtle">this job is more urgent</Badge> : null}
                                      </Text>
                                    )}
                              </Box>
                              <Box as="td" textAlign="right">
                                {!p.mine && <Input size="xs" w="80px" type="number" min="0" step="any" bg="white" textAlign="right" aria-label={`Take from ${p.poNumber || "PO"} ${p.free ? "free" : (p.holder?.job || p.holder?.mrNumber)}`}
                                  value={takes[partKey(p)] ?? ""} onChange={(e) => setTakes((t) => ({ ...t, [partKey(p)]: e.target.value }))} />}
                              </Box>
                              <Box as="td" textAlign="right">
                                {!p.mine && <Button size="xs" colorScheme="blue" variant="outline" isLoading={taking === partKey(p)} onClick={() => takeIncoming(p)}>Take for this job</Button>}
                              </Box>
                            </Box>
                          ))}
                        </Box>
                      </Box>
                      {data.comingIn.parts.some((p) => !p.mine && !p.free) && (
                        <HStack spacing={3} mt={2} align="start">
                          <Text {...row}>Why take it</Text>
                          <Select size="sm" w="240px" bg="white" aria-label="Why take it" placeholder="Choose a reason (when it is another job's)" value={takeReasonId} onChange={(e) => setTakeReasonId(e.target.value)}>
                            {(data.takeReasons ?? []).map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                          </Select>
                          {(takeReason?.needsNote || takeReasonId) && (
                            <Input size="sm" w="220px" bg="white" aria-label="Take note" placeholder={takeReason?.needsNote ? "Say why (needed)" : "A note (optional)"} value={takeNote} onChange={(e) => setTakeNote(e.target.value)} />
                          )}
                        </HStack>
                      )}
                      <Text fontSize="2xs" color="gray.500" mt={1}>Taken material counts in Buy for this job (it is already being bought); the other job buys it again and is told.</Text>
                    </Box>
                  )}

                  {problems.length > 0 && (
                    <Box mt={3} data-testid="line-stock-problems">
                      {problems.map((p) => <Text key={p} fontSize="xs" color="red.600">{p}</Text>)}
                    </Box>
                  )}
                  {data.line.mayMoveHold && data.stock.freeToTake < (need ?? 0) && (
                    <Box mt={3} pt={2} borderTop="1px dashed" borderColor="blue.200">
                      {!moving ? (
                        <Button size="xs" variant="link" colorScheme="orange" onClick={() => setMoving(true)}>Take the held stock first (Move hold)…</Button>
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
              ) : (
                <Box data-testid="line-stock-decided">
                  <Text fontSize="sm">{data.line.choice
                    ? `Approved ${num(data.line.choice.approvedQty)} of ${num(data.line.asked)} ${u}: ${num(data.line.choice.fromStock)} from stock, ${num(data.line.choice.buy)} bought`
                    : `Asked ${num(data.line.asked)} ${u}${data.line.decision === "approved" ? `, approved ${num(data.line.approvedQty)}` : ""}`}</Text>
                  {data.line.decisionReason && <Text fontSize="xs" color="gray.600">{data.line.decisionReason.replace(/^Approved less:\s*/, "")}</Text>}
                </Box>
              )}
            </>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="outline" onClick={onClose}>{mayChoose ? "Cancel" : "Close"}</Button>
          {/* Off while a problem is listed above, saying so (a click did nothing before) */}
          {mayChoose && <Button size="sm" colorScheme="blue" onClick={useThis} isLoading={busy} isDisabled={problems.length > 0} title={problems.length ? "Put right what is listed in red first" : undefined} data-testid="line-stock-use">Use this</Button>}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
