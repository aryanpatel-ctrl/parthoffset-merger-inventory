/**
 * A supplier's quote page (owner 2026-11-18: "open this form directly through the link"): public, no sign-in, no admin
 * menu; the link in the RFQ email / WhatsApp (/public/supplier-quote/<company>/<token>) is the key. It shows our company,
 * the RFQ's number, deadline, items and payment terms; the supplier quotes each line (rate, GST %, delivery days, or not
 * available), its validity and charges, and sends it; or declines with a reason. A sent quote shows here and can be
 * changed until the deadline (a new revision). The server's /api/public/supplier-quote/… checks every rule.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Alert, AlertIcon, Badge, Box, Button, Divider, Flex, FormControl, FormLabel, Grid, Heading, HStack, Input, Select, Spinner,
  Table, Tbody, Td, Text, Textarea, Th, Thead, Tr, VStack,
} from "@chakra-ui/react";
import logo from "../../assets/logo.svg";

// The server's own origin (the screens' API address is …/compat/admin on it); opened from another address (the ngrok
// link on a supplier's phone) during development, the screens' own address, which passes /api/public on to it
const API = (() => {
  try {
    const api = new URL(import.meta.env.VITE_SERVER_URL);
    return import.meta.env.DEV && window.location.hostname !== api.hostname ? "" : api.origin;
  } catch {
    return "";
  }
})();
const money = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qty = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T00:00:00`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "-");
const isoDay = (d) => d.toISOString().slice(0, 10);
const addDays = (n) => isoDay(new Date(Date.now() + n * 864e5));
const num = (v) => (v === "" || v === null || v === undefined ? NaN : Number(v));

const call = async (path, body) => {
  const res = await fetch(`${API}/api/public/supplier-quote/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.status === false) throw new Error(json?.message || `The server answered ${res.status}`);
  return json;
};

export default function SupplierQuotePage() {
  const { company, token } = useParams();
  const base = `${encodeURIComponent(company)}/${encodeURIComponent(token)}`;
  const [page, setPage] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [lines, setLines] = useState([]);
  const [head, setHead] = useState({ validUntil: "", freightCharges: "", packingCharges: "", otherCharges: "", contactName: "" });
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [declining, setDeclining] = useState(false);
  const [declineReason, setDeclineReason] = useState("");

  // The form from the page: the sent quote's figures, or a fresh one (asked quantity, the line's GST, the factory's usual
  // days to deliver and to stay valid: p.defaults, its settings)
  const fill = useCallback((p) => {
    const q = p.quote;
    const byLine = new Map((q?.lines || []).map((l) => [l.rfqLineId, l]));
    setLines(p.rfq.lines.map((l) => {
      const mine = byLine.get(l.rfqLineId);
      return {
        rfqLineId: l.rfqLineId, available: q ? !!mine : true,
        quantity: String(mine?.quantity ?? l.quantity), rate: mine ? String(mine.rate) : "",
        gstPercent: String(mine?.gstPercent ?? (p.gst?.chargesGst === false ? 0 : l.gstPercent ?? "")), deliveryDays: String(mine?.deliveryDays ?? p.defaults?.deliveryDays ?? ""),
      };
    }));
    setHead({
      validUntil: q?.validUntil ? String(q.validUntil).slice(0, 10) : (Number(p.rfq.validityDays) || Number(p.defaults?.validityDays) ? addDays(Number(p.rfq.validityDays) || Number(p.defaults?.validityDays)) : ""),
      freightCharges: q?.freightCharges ? String(q.freightCharges) : "", packingCharges: q?.packingCharges ? String(q.packingCharges) : "",
      otherCharges: q?.otherCharges ? String(q.otherCharges) : "", contactName: q?.contactName || "",
    });
    setEditing(!q && p.canSubmit);
  }, []);

  const load = useCallback(async () => {
    try {
      const json = await call(base);
      setPage(json.data);
      fill(json.data);
    } catch (e) {
      setLoadError(e.message);
    }
  }, [base, fill]);
  useEffect(() => { load(); }, [load]);

  const chargesGst = page?.gst?.chargesGst !== false;
  const inter = !!page?.gst?.isInterState;
  const totals = useMemo(() => {
    let taxable = 0;
    let gst = 0;
    for (const l of lines) {
      if (!l.available) continue;
      const t = (num(l.quantity) || 0) * (num(l.rate) || 0);
      taxable += t;
      gst += chargesGst ? (t * (num(l.gstPercent) || 0)) / 100 : 0;
    }
    const charges = ["freightCharges", "packingCharges", "otherCharges"].reduce((s, k) => s + (num(head[k]) || 0), 0);
    return { taxable, gst, charges, total: taxable + gst + charges };
  }, [lines, head, chargesGst]);

  const setLine = (i, patch) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const submit = async () => {
    setError("");
    const body = {
      contactName: head.contactName.trim() || undefined, validUntil: head.validUntil,
      lines: lines.map((l) => (l.available
        ? { rfqLineId: l.rfqLineId, available: true, quantity: num(l.quantity), rate: num(l.rate), gstPercent: num(l.gstPercent), deliveryDays: Math.round(num(l.deliveryDays)) }
        : { rfqLineId: l.rfqLineId, available: false })),
      ...Object.fromEntries(["freightCharges", "packingCharges", "otherCharges"].filter((k) => head[k] !== "").map((k) => [k, num(head[k])])),
    };
    setBusy(true);
    try {
      const json = await call(`${base}/quote`, body);
      setPage(json.data);
      fill(json.data);
      setDone(json.message || "Thank you: your quote has been sent");
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setError("");
    setBusy(true);
    try {
      const json = await call(`${base}/decline`, { reason: declineReason.trim(), contactName: head.contactName.trim() || undefined });
      setPage(json.data);
      setDeclining(false);
      setDone(json.message || "Thank you for letting us know");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <Shell>
        <Alert status="error" borderRadius="md" data-testid="quote-link-error"><AlertIcon />{loadError}</Alert>
      </Shell>
    );
  }
  if (!page) return <Shell><Flex justify="center" py={20}><Spinner /></Flex></Shell>;

  const { rfq, quote, response } = page;
  const declined = response?.status === "declined";
  const readOnly = !editing;

  return (
    <Shell company={page.company}>
      <Box bg="white" borderWidth="1px" borderColor="gray.200" borderRadius="lg" p={{ base: 4, md: 6 }} data-testid="supplier-quote-page">
        <Flex justify="space-between" align="flex-start" gap={4} wrap="wrap">
          <Box>
            <Text fontSize="sm" color="gray.500">Request for quotation to</Text>
            <Heading size="md" color="gray.800">{page.supplier?.name}</Heading>
          </Box>
          <VStack align={{ base: "flex-start", md: "flex-end" }} spacing={0.5}>
            <HStack><Text fontSize="sm" color="gray.500">RFQ</Text><Text fontWeight="700" data-testid="rfq-number">{rfq.number}</Text></HStack>
            <HStack><Text fontSize="sm" color="gray.500">Quote by</Text><Text fontWeight="600">{day(rfq.quoteDeadline)}</Text></HStack>
            <HStack><Text fontSize="sm" color="gray.500">Payment terms</Text><Text fontWeight="600">{rfq.paymentTermsLabel || "-"}</Text></HStack>
          </VStack>
        </Flex>

        {done && <Alert status="success" mt={4} borderRadius="md" data-testid="quote-done"><AlertIcon />{done}</Alert>}
        {page.stateMessage && <Alert status="warning" mt={4} borderRadius="md"><AlertIcon />{page.stateMessage}</Alert>}
        {declined && <Alert status="info" mt={4} borderRadius="md"><AlertIcon />You declined this RFQ{response.declineReason ? `: ${response.declineReason}` : ""}.</Alert>}
        {quote && !editing && (
          <Alert status="info" mt={4} borderRadius="md" data-testid="quote-sent">
            <AlertIcon />
            <Box flex="1">
              Your quote {quote.number}{quote.revision > 1 ? ` (revision ${quote.revision})` : ""} was sent on {day(quote.submittedAt)}: {money(quote.totalAmount)}, valid until {day(quote.validUntil)}.
            </Box>
            {page.canSubmit && <Button size="sm" colorScheme="blue" variant="outline" onClick={() => setEditing(true)}>Change my quote</Button>}
          </Alert>
        )}

        <Divider my={5} />
        <Heading size="sm" mb={3} color="gray.700">Items</Heading>
        {/* A computer: one table; a phone: one card per item, its boxes one under another (no sideways scrolling) */}
        <Box display={{ base: "none", md: "block" }} overflowX="auto" borderWidth="1px" borderColor="gray.200" borderRadius="md">
          <Table size="sm">
            <Thead bg="blue.50">
              <Tr>
                <Th>Item</Th><Th isNumeric>Asked</Th><Th>Available</Th><Th isNumeric>Your qty</Th><Th isNumeric>Rate (₹)</Th>
                {chargesGst && <Th>GST %</Th>}<Th isNumeric>Days</Th><Th isNumeric>Amount</Th>
              </Tr>
            </Thead>
            <Tbody>
              {rfq.lines.map((l, i) => {
                const f = lines[i] || {};
                const amount = f.available ? (num(f.quantity) || 0) * (num(f.rate) || 0) : 0;
                return (
                  <Tr key={l.rfqLineId} data-testid={`quote-line-${l.lineNo}`}>
                    <Td minW="220px">
                      <Text fontWeight="600" fontSize="sm">{l.itemName}</Text>
                      {l.specification && <Text fontSize="xs" color="gray.500">{l.specification}</Text>}
                    </Td>
                    <Td isNumeric whiteSpace="nowrap">
                      {qty(l.quantity)} {l.uom}
                      {l.inStock && <Text fontSize="xs" color="gray.500">= {qty(l.inStock.quantity)} {l.inStock.uom}</Text>}
                    </Td>
                    <Td>
                      <Select size="sm" w="90px" value={f.available ? "yes" : "no"} isDisabled={readOnly} aria-label={`Available ${l.itemName}`} onChange={(e) => setLine(i, { available: e.target.value === "yes" })}>
                        <option value="yes">Yes</option><option value="no">No</option>
                      </Select>
                    </Td>
                    <Td isNumeric><Input size="sm" w="100px" type="number" min="0" value={f.quantity} isDisabled={readOnly || !f.available} aria-label={`Quantity ${l.itemName}`} onChange={(e) => setLine(i, { quantity: e.target.value })} /></Td>
                    <Td isNumeric><Input size="sm" w="100px" type="number" min="0" step="0.01" placeholder="0.00" value={f.rate} isDisabled={readOnly || !f.available} aria-label={`Rate ${l.itemName}`} onChange={(e) => setLine(i, { rate: e.target.value })} /></Td>
                    {chargesGst && (
                      <Td>
                        <Select size="sm" w="90px" value={f.gstPercent} isDisabled={readOnly || !f.available} aria-label={`GST ${l.itemName}`} onChange={(e) => setLine(i, { gstPercent: e.target.value })}>
                          {(page?.gst?.rates || []).map((r) => <option key={r} value={r}>{r}%</option>)}
                        </Select>
                      </Td>
                    )}
                    <Td isNumeric><Input size="sm" w="70px" type="number" min="0" value={f.deliveryDays} isDisabled={readOnly || !f.available} aria-label={`Delivery days ${l.itemName}`} onChange={(e) => setLine(i, { deliveryDays: e.target.value })} /></Td>
                    <Td isNumeric whiteSpace="nowrap" fontWeight="600">{f.available ? money(amount) : <Badge>Not available</Badge>}</Td>
                  </Tr>
                );
              })}
            </Tbody>
          </Table>
        </Box>
        <VStack display={{ base: "flex", md: "none" }} align="stretch" spacing={3}>
          {rfq.lines.map((l, i) => {
            const f = lines[i] || {};
            const amount = f.available ? (num(f.quantity) || 0) * (num(f.rate) || 0) : 0;
            return (
              <Box key={l.rfqLineId} borderWidth="1px" borderColor="gray.200" borderRadius="md" p={3} data-testid={`quote-card-${l.lineNo}`}>
                <Text fontWeight="700" fontSize="sm">{l.itemName}</Text>
                {l.specification && <Text fontSize="xs" color="gray.500">{l.specification}</Text>}
                <Text fontSize="sm" color="gray.600" mt={1}>
                  Asked: <b>{qty(l.quantity)} {l.uom}</b>{l.inStock ? ` (= ${qty(l.inStock.quantity)} ${l.inStock.uom})` : ""}
                </Text>
                <Grid templateColumns="1fr 1fr" gap={2} mt={3}>
                  <FormControl>
                    <FormLabel fontSize="xs" mb={1}>Available</FormLabel>
                    <Select size="sm" value={f.available ? "yes" : "no"} isDisabled={readOnly} onChange={(e) => setLine(i, { available: e.target.value === "yes" })}>
                      <option value="yes">Yes</option><option value="no">No</option>
                    </Select>
                  </FormControl>
                  <FormControl>
                    <FormLabel fontSize="xs" mb={1}>Your qty ({l.uom})</FormLabel>
                    <Input size="sm" type="number" inputMode="decimal" value={f.quantity} isDisabled={readOnly || !f.available} onChange={(e) => setLine(i, { quantity: e.target.value })} />
                  </FormControl>
                  <FormControl isRequired={f.available}>
                    <FormLabel fontSize="xs" mb={1}>Rate (₹ per {l.uom})</FormLabel>
                    <Input size="sm" type="number" inputMode="decimal" placeholder="0.00" value={f.rate} isDisabled={readOnly || !f.available} onChange={(e) => setLine(i, { rate: e.target.value })} />
                  </FormControl>
                  {chargesGst && (
                    <FormControl>
                      <FormLabel fontSize="xs" mb={1}>GST %</FormLabel>
                      <Select size="sm" value={f.gstPercent} isDisabled={readOnly || !f.available} onChange={(e) => setLine(i, { gstPercent: e.target.value })}>
                        {(page?.gst?.rates || []).map((r) => <option key={r} value={r}>{r}%</option>)}
                      </Select>
                    </FormControl>
                  )}
                  <FormControl>
                    <FormLabel fontSize="xs" mb={1}>Delivery days</FormLabel>
                    <Input size="sm" type="number" inputMode="numeric" value={f.deliveryDays} isDisabled={readOnly || !f.available} onChange={(e) => setLine(i, { deliveryDays: e.target.value })} />
                  </FormControl>
                  <Box alignSelf="end" textAlign="right" pb={1}>
                    <Text fontSize="xs" color="gray.500">Amount</Text>
                    <Text fontWeight="700">{f.available ? money(amount) : "Not available"}</Text>
                  </Box>
                </Grid>
              </Box>
            );
          })}
        </VStack>

        <Grid templateColumns={{ base: "1fr", md: "1.3fr 1fr" }} gap={6} mt={5}>
          <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap={3} alignContent="start">
            <FormControl isRequired>
              <FormLabel fontSize="sm">Quote valid until</FormLabel>
              <Input size="sm" type="date" value={head.validUntil} isDisabled={readOnly} onChange={(e) => setHead({ ...head, validUntil: e.target.value })} aria-label="Quote valid until" />
            </FormControl>
            <FormControl>
              <FormLabel fontSize="sm">Your name</FormLabel>
              <Input size="sm" value={head.contactName} isDisabled={readOnly} placeholder="Who is quoting" onChange={(e) => setHead({ ...head, contactName: e.target.value })} aria-label="Your name" />
            </FormControl>
            {[["freightCharges", "Freight (₹)"], ["packingCharges", "Packing (₹)"], ["otherCharges", "Other charges (₹)"]].map(([k, label]) => (
              <FormControl key={k}>
                <FormLabel fontSize="sm">{label}</FormLabel>
                <Input size="sm" type="number" min="0" placeholder="0" value={head[k]} isDisabled={readOnly} onChange={(e) => setHead({ ...head, [k]: e.target.value })} aria-label={label} />
              </FormControl>
            ))}
          </Grid>
          <Box bg="gray.50" borderRadius="md" p={4} alignSelf="start">
            <Heading size="xs" mb={3} color="gray.700">Quote summary</Heading>
            <Row label="Items" value={money(totals.taxable)} />
            {chargesGst && <Row label={`GST (${inter ? "IGST" : "CGST + SGST"})`} value={money(totals.gst)} />}
            <Row label="Charges" value={money(totals.charges)} />
            <Divider my={2} />
            <Row label="Total" value={money(totals.total)} strong testId="quote-total" />
          </Box>
        </Grid>

        {error && <Alert status="error" mt={4} borderRadius="md" data-testid="quote-error"><AlertIcon />{error}</Alert>}

        {editing && (
          <Flex mt={5} gap={3} justify="flex-end" wrap="wrap">
            {quote && <Button size="sm" variant="ghost" onClick={() => { fill(page); setError(""); }}>Keep my sent quote</Button>}
            {page.canDecline && !quote && <Button size="sm" variant="outline" colorScheme="red" onClick={() => setDeclining(true)}>We can't quote</Button>}
            <Button size="sm" colorScheme="blue" bg="#275B9B" isLoading={busy} onClick={submit} data-testid="submit-quote">{quote ? "Send changed quote" : "Submit quote"}</Button>
          </Flex>
        )}

        {declining && (
          <Box mt={4} borderWidth="1px" borderColor="red.200" bg="red.50" borderRadius="md" p={4}>
            <FormControl isRequired>
              <FormLabel fontSize="sm">Why can't you quote?</FormLabel>
              <Textarea size="sm" bg="white" value={declineReason} onChange={(e) => setDeclineReason(e.target.value)} placeholder="e.g. this board is out of stock with us" aria-label="Decline reason" />
            </FormControl>
            <Flex mt={3} gap={2} justify="flex-end">
              <Button size="sm" variant="ghost" onClick={() => setDeclining(false)}>Back</Button>
              <Button size="sm" colorScheme="red" isLoading={busy} onClick={decline}>Decline the RFQ</Button>
            </Flex>
          </Box>
        )}
      </Box>
      <Text fontSize="xs" color="gray.500" textAlign="center" mt={4}>
        This link is only for {page.supplier?.name}. It works until {day(page.link?.expiresAt)}.
      </Text>
    </Shell>
  );
}

function Row({ label, value, strong, testId }) {
  return (
    <Flex justify="space-between" py={0.5}>
      <Text fontSize="sm" color={strong ? "gray.800" : "gray.600"} fontWeight={strong ? "700" : "400"}>{label}</Text>
      <Text fontSize={strong ? "md" : "sm"} fontWeight={strong ? "700" : "500"} color={strong ? "green.700" : "gray.800"} data-testid={testId}>{value}</Text>
    </Flex>
  );
}

function Shell({ company, children }) {
  return (
    <Box minH="100vh" bg="#F4F6F9" py={{ base: 4, md: 10 }} px={4}>
      <Box maxW="1000px" mx="auto">
        <Flex align="center" justify="space-between" mb={4} gap={3} wrap="wrap">
          <HStack spacing={3}>
            <img src={logo} alt="" style={{ height: 34 }} />
            <Box>
              <Heading size="sm" color="#275B9B">{company?.legalName || company?.name || ""}</Heading>
              {company?.gstin && <Text fontSize="xs" color="gray.500">GSTIN {company.gstin}</Text>}
            </Box>
          </HStack>
          <Text fontSize="sm" color="gray.500">Supplier quotation</Text>
        </Flex>
        {children}
      </Box>
    </Box>
  );
}
