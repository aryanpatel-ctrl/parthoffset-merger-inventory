/**
 * Create RFQ for a re-order MR (goods rejected at QC, the supplier settled by debit note) or an order increase: the
 * earlier RFQ in full, so the buyer sees everything about the last quotes before asking again (owner request
 * 2026-10-28; it replaced a box with only supplier, quote, first-line rate, total and validity).
 *   - the quotes: ticked ones are carried into the new RFQ (recorded as quotes when it is sent); every quote opens to
 *     all its lines, charges, totals, terms and remarks
 *   - why this RFQ, the earlier RFQ and who was asked, what was decided, what happened after
 * Data: GET /inventory/material-requisition/:id/shortfall-sourcing (`sourcing`: what may be carried, the ticks) and
 * GET /inventory/material-requisition/:id/earlier-rfq (`context`: the rest; money of the debit note only for users
 * who may read debit notes). `readOnly`: a saved draft (its carried quotes were chosen when it was created).
 */
import { Fragment, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import {
  Accordion, AccordionButton, AccordionIcon, AccordionItem, AccordionPanel, Badge, Box, Checkbox, Flex, IconButton, Link,
  SimpleGrid, Stack, Table, Tbody, Td, Text, Th, Thead, Tr,
} from "@chakra-ui/react";
import { FiChevronDown, FiChevronRight } from "react-icons/fi";
import { formatDate, formatDateTime, formatMoney, formatRate, formatNumber } from "../../../shared/doc";
import { viewUrlOf } from "../utils/docLifecycle";

const num = (v) => (v === null || v === undefined || v === "" ? "—" : formatNumber(v));
const money = (v) => (v === null || v === undefined ? "—" : formatMoney(v));
const docLink = (type, id, label) => (id ? <Link as={RouterLink} to={viewUrlOf(type, id)} textDecoration="underline">{label}</Link> : label);
// "po_generated" → "PO generated", "partially_received" → "Partially received"
const words = (s) => { const t = String(s || "").replace(/_/g, " ").replace(/\bpo\b/gi, "PO"); return t.charAt(0).toUpperCase() + t.slice(1); };

const RESPONSE = { quoted: "Quoted", declined: "Declined", withdrawn: "Withdrawn", pending: "No reply" };
const QUOTE_STATUS = { selected: ["Selected", "green"], rejected: ["Not selected", "gray"], expired: ["Expired", "red"] };

const Pair = ({ label, children }) => (
  <Box>
    <Text fontSize="10px" color="fg.muted" textTransform="uppercase" letterSpacing="0.03em">{label}</Text>
    <Text fontSize="sm" color="fg.default">{children === null || children === undefined || children === "" ? "—" : children}</Text>
  </Box>
);

const Section = ({ title, children }) => (
  <AccordionItem border="none">
    <AccordionButton px={1} py={1.5} _hover={{ bg: "blackAlpha.50" }}>
      <Text flex="1" textAlign="left" fontSize="sm" fontWeight="medium">{title}</Text>
      <AccordionIcon />
    </AccordionButton>
    <AccordionPanel px={1} pt={1} pb={3}>{children}</AccordionPanel>
  </AccordionItem>
);

/** One quotation in full: every line, then charges, totals and terms */
function QuoteDetails({ q }) {
  return (
    <Box bg="white" border="1px solid" borderColor="border.default" borderRadius="md" p={3}>
      <Box overflowX="auto">
        <Table size="sm">
          <Thead>
            <Tr>
              <Th>Item</Th><Th isNumeric>Qty quoted</Th><Th isNumeric>Rate</Th><Th isNumeric>GST %</Th><Th isNumeric>Delivery (days)</Th><Th>Remarks</Th>
            </Tr>
          </Thead>
          <Tbody>
            {q.lines.map((l, i) => (
              <Tr key={i} opacity={l.isAvailable ? 1 : 0.6}>
                <Td fontSize="sm">{l.itemName}{l.offeredGsm ? <Text as="span" color="fg.muted"> · offers {l.offeredGsm} GSM</Text> : null}</Td>
                <Td isNumeric fontSize="sm">{l.isAvailable ? `${num(l.quotedQty)} ${l.unit || ""}` : "Not quoted"}</Td>
                <Td isNumeric fontSize="sm">{l.isAvailable ? `${formatRate(l.rate)}${l.unit ? ` / ${l.unit}` : ""}` : "—"}</Td>
                <Td isNumeric fontSize="sm">{l.isAvailable ? num(l.gstPercent) : "—"}</Td>
                <Td isNumeric fontSize="sm">{l.isAvailable ? num(l.deliveryDays) : "—"}</Td>
                <Td fontSize="xs" color="fg.muted">{l.remarks || ""}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      <SimpleGrid columns={{ base: 2, md: 4 }} spacingX={6} spacingY={2} mt={3}>
        <Pair label="Subtotal">{money(q.subtotal)}</Pair>
        <Pair label="GST">{money(q.totalGst)}</Pair>
        <Pair label="Freight · packing · other">{`${money(q.freightCharges)} · ${money(q.packingCharges)} · ${money(q.otherCharges)}`}</Pair>
        <Pair label="Grand total">{money(q.grandTotal)}</Pair>
        <Pair label="Payment terms">{q.paymentTermsLabel}</Pair>
        <Pair label="Delivery terms">{q.deliveryTerms}</Pair>
        <Pair label="Warranty">{q.warrantyTerms}</Pair>
        <Pair label="Valid until">{`${formatDate(q.validUntil)}${q.expired ? " (expired)" : ""}`}</Pair>
        <Pair label="Quote date">{formatDate(q.quoteDate)}</Pair>
        <Pair label="Supplier's reference">{q.supplierRefNumber}</Pair>
        <Pair label="Entered">{`${q.submittedVia === "vendor_link" ? "by the supplier (link)" : "by our staff"}${q.revision ? ` · revised ${q.revision}×` : ""}`}</Pair>
        <Pair label={q.quoteStatus === "selected" ? "Why selected" : q.quoteStatus === "rejected" ? "Why not selected" : "Decision"}>{q.selectionReason || q.rejectionReason || (q.quoteStatus === "received" ? "Not decided" : "")}</Pair>
      </SimpleGrid>
      {q.remarks && <Text fontSize="xs" color="fg.muted" mt={2}>Remarks: {q.remarks}</Text>}
    </Box>
  );
}

export default function EarlierRfqPanel({ sourcing, context, picked, onToggle, readOnly = false }) {
  const [open, setOpen] = useState(() => new Set());
  if (!sourcing?.applies && !context?.applies) return null;
  const increase = (context?.kind || sourcing?.kind) === "order_increase";
  const rfq = context?.rfq || sourcing?.rfq || null;
  const options = sourcing?.options || [];
  const optionOf = new Map(options.map((o) => [String(o.quoteId), o]));
  // Every quote on the earlier RFQ (context), or only the offered ones while it loads
  const quotes = context?.quotes || options.map((o) => ({ _id: o.quoteId, quoteNumber: o.quoteNumber, supplierName: o.supplier?.supplierName, validUntil: o.validUntil, expired: o.expired, offered: true, lines: [] }));
  const why = context?.why || null;
  const toggle = (id) => setOpen((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const failedPo = why?.failedPo || sourcing?.failedPo;
  const debitNoteNumber = why?.debitNote?.debitNoteNumber || sourcing?.debitNoteNumber;
  const oi = why?.orderIncrease || sourcing?.orderIncrease;
  const parentMr = why?.parentMr || sourcing?.parentMr;

  return (
    <Box mt={4} p={3} border="1px solid" borderColor="indicator.orange.bg" bg="notice.yellow.bg" borderRadius="md" data-testid="carried-quotes">
      <Stack spacing={1} mb={2}>
        <Text fontSize="sm" fontWeight="medium" color="fg.default">
          {increase
            ? <>Order increase{oi ? ` ${Number(oi.from).toLocaleString("en-IN")} → ${Number(oi.to).toLocaleString("en-IN")} (${oi.sobNo})` : ""}{parentMr ? ` · more for ${parentMr.requisitionNo}` : ""}</>
            : <>Re-order after {debitNoteNumber ? `debit note ${debitNoteNumber}` : "a debit note"}{failedPo ? ` (${failedPo.supplierName || "the supplier"} will not supply it on ${failedPo.poNumber})` : ""}</>}
        </Text>
        <Text fontSize="xs" color="fg.muted">
          {rfq
            ? options.length
              ? `Quotes received on ${rfq.rfqNumber}${increase ? " (every supplier, at its quoted rate)" : " (the other suppliers)"}. ${readOnly ? "Carried quotes were chosen when this RFQ was created." : "Ticked quotes are added to this RFQ as they are (no need to ask again); add new suppliers below as well."} Open a quote to see all of it.`
              : `${rfq.rfqNumber} has no ${increase ? "usable quote" : "quote from another supplier"} for this. Choose suppliers below.`
            : "No earlier RFQ for it. Choose suppliers below."}
        </Text>
      </Stack>

      {quotes.length > 0 && (
        <Box overflowX="auto" bg="white" borderRadius="md">
          <Table size="sm">
            <Thead>
              <Tr>
                <Th w="28px" />
                {!readOnly && <Th w="32px" />}
                <Th>Supplier</Th>
                <Th>Quote</Th>
                <Th>Rate for this MR</Th>
                <Th isNumeric>Total for this MR</Th>
                <Th isNumeric>Quoted total</Th>
                <Th>Valid until</Th>
                <Th>Status</Th>
              </Tr>
            </Thead>
            <Tbody>
              {quotes.map((q) => {
                const id = String(q._id);
                const o = optionOf.get(id);
                const usable = !!o && !o.expired && o.enough;
                const [statusLabel, statusColor] = QUOTE_STATUS[q.quoteStatus] || ["Received", "blue"];
                const isOpen = open.has(id);
                return (
                  <Fragment key={id}>
                    <Tr opacity={o || !context ? 1 : 0.65}>
                      <Td px={1}>
                        {q.lines?.length > 0 && (
                          <IconButton size="xs" variant="ghost" aria-label={`${isOpen ? "Hide" : "Show"} ${q.quoteNumber}`} aria-expanded={isOpen}
                            icon={isOpen ? <FiChevronDown /> : <FiChevronRight />} onClick={() => toggle(id)} />
                        )}
                      </Td>
                      {!readOnly && (
                        <Td><Checkbox colorScheme="brand" isChecked={usable && picked?.has(id)} isDisabled={!usable} onChange={() => onToggle?.(id)} aria-label={`Use ${q.quoteNumber}`} /></Td>
                      )}
                      <Td fontSize="sm">{q.supplierName}</Td>
                      <Td fontSize="sm">{q.quoteNumber}{q.revision ? <Text as="span" color="fg.muted"> · rev {q.revision}</Text> : null}</Td>
                      <Td fontSize="xs">
                        {o ? o.lines.filter(Boolean).map((l) => <Box key={l.rfqItemIndex}>{`${l.itemName}: ${formatRate(l.rate)} / ${l.unit} · need ${num(l.need)}`}{!o.expired && !l.enough ? <Text as="span" color="fg.muted">{` · offers only ${num(l.free)}`}</Text> : null}</Box>) : <Text color="fg.muted">{q.leftOut ? `Left out: ${q.leftOut}` : "—"}</Text>}
                      </Td>
                      <Td isNumeric fontSize="sm">{o && o.total !== null && o.total !== undefined ? formatMoney(o.total) : "—"}</Td>
                      <Td isNumeric fontSize="sm">{money(q.grandTotal)}</Td>
                      <Td fontSize="sm">{formatDate(q.validUntil)}{q.expired && <Text as="span" color="red.600"> · expired</Text>}</Td>
                      <Td><Badge colorScheme={statusColor} fontSize="10px">{statusLabel}</Badge></Td>
                    </Tr>
                    {isOpen && (
                      <Tr>
                        <Td colSpan={readOnly ? 8 : 9} bg="bg.muted" p={2}><QuoteDetails q={q} /></Td>
                      </Tr>
                    )}
                  </Fragment>
                );
              })}
            </Tbody>
          </Table>
        </Box>
      )}

      {context?.applies && (
        <Accordion allowMultiple defaultIndex={[0]} mt={3}>
          <Section title="Why this RFQ">
            {increase ? (
              <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
                <Pair label="Order increase">{oi ? `${Number(oi.from).toLocaleString("en-IN")} → ${Number(oi.to).toLocaleString("en-IN")} (${oi.sobNo})` : ""}</Pair>
                <Pair label="Main MR">{parentMr ? docLink("mr", parentMr._id, parentMr.requisitionNo) : ""}</Pair>
                <Pair label="Reason">{why?.text}</Pair>
              </SimpleGrid>
            ) : (
              <Stack spacing={2}>
                <SimpleGrid columns={{ base: 1, md: 4 }} spacing={3}>
                  <Pair label="Rejected on">{failedPo ? <>{docLink("po", failedPo._id, failedPo.poNumber)} · {failedPo.supplierName}</> : ""}</Pair>
                  <Pair label="Goods receipt">{why?.purchaseReturn?.grn ? <>{docLink("grn", why.purchaseReturn.grn._id, why.purchaseReturn.grn.grnNumber)} · {formatDate(why.purchaseReturn.grn.receiptDate)}</> : ""}</Pair>
                  <Pair label="Purchase return">{why?.purchaseReturn ? <>{docLink("purchaseReturn", why.purchaseReturn._id, why.purchaseReturn.returnNumber)} · {words(why.purchaseReturn.returnStatus)}</> : ""}</Pair>
                  <Pair label="Debit note">{why?.debitNote ? <>{docLink("debitNote", why.debitNote._id, why.debitNote.debitNoteNumber)} · {words(why.debitNote.debitNoteStatus)}{why.debitNote.totalAmount !== undefined ? ` · ${formatMoney(why.debitNote.totalAmount)}` : ""}</> : ""}</Pair>
                  <Pair label="Debit note chosen">{why?.purchaseReturn?.decision ? `${why.purchaseReturn.decision.by || ""}${why.purchaseReturn.decision.via === "supplier_link" ? " (supplier link)" : " (our staff)"} · ${formatDateTime(why.purchaseReturn.decision.at)}` : ""}</Pair>
                  <Pair label="Old rate">{(failedPo?.rates || []).map((r) => `${r.itemName}: ${formatRate(r.rate)} / ${r.unit}`).join("; ")}</Pair>
                </SimpleGrid>
                {(why?.purchaseReturn?.lines || []).length > 0 && (
                  <Table size="sm" bg="white" borderRadius="md">
                    <Thead><Tr><Th>Item rejected</Th><Th isNumeric>Rejected</Th><Th isNumeric>Returned</Th><Th>Reason</Th>{why.purchaseReturn.lines[0].amount !== undefined && <Th isNumeric>Amount</Th>}</Tr></Thead>
                    <Tbody>
                      {why.purchaseReturn.lines.map((l, i) => (
                        <Tr key={i}>
                          <Td fontSize="sm">{l.itemName}</Td>
                          <Td isNumeric fontSize="sm">{`${num(l.rejectedQty)} ${l.unit || ""}`}</Td>
                          <Td isNumeric fontSize="sm">{`${num(l.returnQty)} ${l.unit || ""}`}</Td>
                          <Td fontSize="sm">{words(l.reason)}</Td>
                          {l.amount !== undefined && <Td isNumeric fontSize="sm">{formatMoney(l.amount)}</Td>}
                        </Tr>
                      ))}
                    </Tbody>
                  </Table>
                )}
              </Stack>
            )}
          </Section>

          {context.rfq && (
            <Section title={`Earlier RFQ ${context.rfq.rfqNumber} · ${words(context.rfq.rfqStatus)}`}>
              <SimpleGrid columns={{ base: 1, md: 4 }} spacing={3} mb={3}>
                <Pair label="RFQ">{docLink("rfq", context.rfq._id, context.rfq.rfqNumber)}</Pair>
                <Pair label="Made by · on">{`${context.rfq.createdBy || "—"} · ${formatDate(context.rfq.rfqDate)}`}</Pair>
                <Pair label="Quotes were due">{formatDateTime(context.rfq.validUntil)}</Pair>
                <Pair label="Payment terms (ours)">{context.rfq.paymentTermsLabel}</Pair>
                <Pair label="Delivery terms">{context.rfq.deliveryTerms}</Pair>
                <Pair label="Quotation to stay valid">{context.rfq.quotationValidity ? `${context.rfq.quotationValidity} days` : ""}</Pair>
                <Pair label="Items asked">{context.rfq.items.map((it) => `${it.itemName}: ${num(it.quantity)} ${it.unit || ""}`).join("; ")}</Pair>
                {context.rfq.cancelReason && <Pair label="Cancelled because">{context.rfq.cancelReason}</Pair>}
              </SimpleGrid>
              <Table size="sm" bg="white" borderRadius="md">
                <Thead><Tr><Th>Supplier asked</Th><Th>Sent</Th><Th>Answer</Th><Th>Note</Th></Tr></Thead>
                <Tbody>
                  {context.suppliers.map((s, i) => (
                    <Tr key={i}>
                      <Td fontSize="sm">{s.supplierName}{s.addedAfterSend ? <Text as="span" color="fg.muted"> · added later</Text> : null}</Td>
                      <Td fontSize="sm">{s.sentAt ? `${formatDate(s.sentAt)} · ${words(s.sentVia)}` : "—"}</Td>
                      <Td fontSize="sm">{RESPONSE[s.responseStatus] || words(s.responseStatus)}{s.respondedAt ? ` · ${formatDate(s.respondedAt)}` : ""}</Td>
                      <Td fontSize="xs" color="fg.muted">{s.declineReason || s.withdrawReason || ""}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </Section>
          )}

          {context.rfq && (
            <Section title="What was decided">
              {context.review ? (
                <SimpleGrid columns={{ base: 1, md: 4 }} spacing={3}>
                  <Pair label="Quotation Review">{context.review._id ? docLink("quotationReview", context.review._id, context.review.csNumber) : "Selected on the RFQ"}</Pair>
                  <Pair label="Selected">{context.review.selectedSuppliers.join(", ") || (context.quotes.filter((q) => q.quoteStatus === "selected").map((q) => q.supplierName).join(", "))}{context.review.split ? " (split)" : ""}</Pair>
                  <Pair label="By · on">{context.review.selectedBy ? `${context.review.selectedBy} · ${formatDateTime(context.review.selectedAt)}` : ""}</Pair>
                  <Pair label="Why">{context.review.selectionReason}</Pair>
                </SimpleGrid>
              ) : <Text fontSize="sm" color="fg.muted">Nothing was selected on {context.rfq.rfqNumber}.</Text>}
            </Section>
          )}

          {context.rfq && (
            <Section title={`What happened after (${context.after.length} PO${context.after.length === 1 ? "" : "s"})`}>
              {context.after.length ? (
                <Table size="sm" bg="white" borderRadius="md">
                  <Thead><Tr><Th>PO</Th><Th>Supplier</Th><Th>Ordered</Th><Th isNumeric>Total</Th><Th>Received (GRN)</Th></Tr></Thead>
                  <Tbody>
                    {context.after.map((p) => (
                      <Tr key={p._id}>
                        <Td fontSize="sm">
                          {docLink("po", p._id, p.poNumber)} · {words(p.poStatus)}
                          {p.how === "quote_reused" && <Text fontSize="xs" color="fg.muted">quote reused{p.reusedFor ? ` (${words(p.reusedFor)})` : ""}</Text>}
                          {p.cancellationReason && <Text fontSize="xs" color="fg.muted">{p.cancellationReason}</Text>}
                        </Td>
                        <Td fontSize="sm">{p.supplierName}</Td>
                        <Td fontSize="xs">{p.lines.map((l, i) => <Box key={i}>{`${l.itemName}: ${num(l.quantity)} ${l.unit || ""} @ ${formatRate(l.rate)}`}{l.shortClosedQty ? ` · ${num(l.shortClosedQty)} closed short` : ""}</Box>)}</Td>
                        <Td isNumeric fontSize="sm">{money(p.totalAmount)}</Td>
                        <Td fontSize="xs">
                          {p.grns.length ? p.grns.map((g) => (
                            <Flex key={g._id} gap={1} wrap="wrap">
                              {docLink("grn", g._id, g.grnNumber)}
                              <Text as="span">{`· received ${num(g.received)} · accepted ${num(g.accepted)}`}</Text>
                              {g.rejected > 0 && <Text as="span" color="red.600">{`· rejected ${num(g.rejected)}`}</Text>}
                            </Flex>
                          )) : <Text color="fg.muted">Nothing received yet</Text>}
                        </Td>
                      </Tr>
                    ))}
                  </Tbody>
                </Table>
              ) : <Text fontSize="sm" color="fg.muted">No PO was made on {context.rfq.rfqNumber}.</Text>}
            </Section>
          )}
        </Accordion>
      )}
    </Box>
  );
}
