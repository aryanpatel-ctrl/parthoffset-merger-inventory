/**
 * A tooling vendor's page for a Process Approval step (printing plate, coating plate, die drawing, foils, emboss): public,
 * no sign-in, no admin menu; the link in the "Send to vendor" email (/public/process-step/<company>/<token>) is the key.
 * Found missing 2026-12-24 (owner: Process Approval "not much accurate"): the email's link led to no page, so a step
 * never became Viewed and a vendor could never reply. Opening it marks the step viewed; the vendor sees what was sent
 * (the job, the file, the requirements) and answers Ready or Needs a change, with a message and a file link.
 */
import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  Alert, AlertIcon, Badge, Box, Button, Divider, Flex, FormControl, FormLabel, Heading, HStack, Input, Link, Radio, RadioGroup,
  Spinner, Table, Tbody, Td, Text, Textarea, Th, Thead, Tooltip, Tr, VStack,
} from "@chakra-ui/react";
import logo from "../../assets/logo.svg";
import { PUBLIC_SERVER_ORIGIN as API } from "../../config/constants";

const when = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
const colours = (s) => (s ? [s.c && "C", s.m && "M", s.y && "Y", s.k && "K", ...(s.pantoneInks || [])].filter(Boolean).join(", ") || "-" : "-");

/** What the request asks for, per kind */
function Details({ kind, request }) {
  const d = request.details || {};
  const rows = [];
  if (kind === "printing_plate") {
    rows.push(["Front plates", d.frontPlates], ["Back plates", d.backPlates]);
    if (request.sides) rows.push(["Front colours", colours(request.sides.front)], ["Back colours", colours(request.sides.back)]);
    const extras = (d.extras || []).reduce((t, e) => t + (Number(e.qty) || (e.pantoneInkIds?.length ?? 0) || 1), 0);
    if (extras) rows.push(["Extra plates", extras]);
  } else if (kind === "coating_plate") {
    rows.push(["Plates", d.plates]);
    (d.coatings || []).forEach((c) => rows.push([c.name, `${c.plates} plate${c.plates === 1 ? "" : "s"}`]));
    if (d.colourCode) rows.push(["Colour", d.colourCode]);
  } else if (kind === "die_drawing") {
    rows.push(["Type", d.drawingType === "manual" ? "New" : d.drawingType === "repeat" ? "Repeat" : "Auto"]);
    if (d.reference) rows.push(["Reference", d.reference]);
  } else if (kind === "foils") {
    if (d.front?.on) rows.push(["Front foils", d.front.colours?.join(", ") || "-"]);
    if (d.back?.on) rows.push(["Back foils", d.back.colours?.join(", ") || "-"]);
  } else if (kind === "emboss") {
    if (d.types?.length) rows.push(["Emboss", d.types.join(", ")]);
    if (d.description) rows.push(["Description", d.description]);
  }
  if (request.machine) {
    rows.push(["Machine", request.machine.name]);
    if (request.machine.plateLengthMm && request.machine.plateWidthMm) rows.push(["Plate size (mm)", `${request.machine.plateLengthMm} x ${request.machine.plateWidthMm}`]);
  }
  return (
    <Box display="grid" gridTemplateColumns={{ base: "1fr", md: "1fr 1fr" }} gap={2}>
      {rows.map(([k, v]) => (
        <HStack key={k} justify="space-between" borderBottomWidth="1px" borderColor="gray.100" py={1}>
          <Text fontSize="sm" color="gray.500">{k}</Text>
          <Text fontSize="sm" fontWeight="600">{v ?? "-"}</Text>
        </HStack>
      ))}
    </Box>
  );
}

export default function VendorStepPage() {
  const { company, token } = useParams();
  const base = `${API}/api/public/process-step/${encodeURIComponent(company)}/${encodeURIComponent(token)}`;
  const [page, setPage] = useState(null);
  const [error, setError] = useState("");
  const [answer, setAnswer] = useState("ready");
  const [message, setMessage] = useState("");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");

  const read = async (res) => {
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json?.status === false) throw new Error(json?.message || `The server answered ${res.status}`);
    return json.data;
  };

  useEffect(() => {
    let live = true;
    fetch(base).then(read).then((d) => live && setPage(d)).catch((e) => live && setError(e.message));
    return () => { live = false; };
  }, [base]);

  const send = useCallback(async () => {
    setSending(true);
    setSendError("");
    try {
      const d = await read(await fetch(`${base}/response`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer, message, attachmentUrl: attachmentUrl.trim() || null }),
      }));
      setPage(d);
      setMessage("");
      setAttachmentUrl("");
    } catch (e) {
      setSendError(e.message);
    } finally {
      setSending(false);
    }
  }, [answer, attachmentUrl, base, message]);

  if (error) return <Shell><Alert status="error" borderRadius="md" data-testid="step-link-error"><AlertIcon />{error}</Alert></Shell>;
  if (!page) return <Shell><Flex justify="center" py={20}><Spinner /></Flex></Shell>;

  const { request, link } = page;
  const blocked = !link.canRespond ? link.whyNot : !message.trim() ? "Write a message: what is ready, or what has to change" : "";

  return (
    <Shell kindLabel={page.kindLabel}>
      <Box bg="white" borderWidth="1px" borderColor="gray.200" borderRadius="lg" p={{ base: 4, md: 6 }} data-testid="vendor-step-page">
        <Flex justify="space-between" align="flex-start" gap={4} wrap="wrap">
          <Box>
            <Text fontSize="sm" color="gray.500">{page.kindLabel} request {request.round > 1 ? `(sent ${request.round})` : ""}</Text>
            <Heading size="md" color="gray.800">{page.number}</Heading>
            {request.vendorName && <Text fontSize="sm" color="gray.600">To {request.vendorName}</Text>}
          </Box>
          <VStack align={{ base: "flex-start", md: "flex-end" }} spacing={0.5}>
            <Badge colorScheme={["approved", "drawing_approved", "done"].includes(page.status) ? "green" : ["rejected", "correction_required"].includes(page.status) ? "red" : "blue"} data-testid="step-status">{page.plateStatus}</Badge>
            <HStack><Text fontSize="sm" color="gray.500">Sent</Text><Text fontSize="sm" fontWeight="600">{when(request.sentAt)}</Text></HStack>
            <HStack><Text fontSize="sm" color="gray.500">Job Sheet</Text><Text fontSize="sm" fontWeight="600">{request.sheetNumber}</Text></HStack>
          </VStack>
        </Flex>

        <Divider my={4} />
        <Flex gap={3} wrap="wrap" align="center">
          <Button as="a" href={request.fileUrl} target="_blank" rel="noopener noreferrer" colorScheme="blue" size="sm" data-testid="step-file">
            Open the file{request.fileName ? `: ${request.fileName}` : ""}
          </Button>
          <Text fontSize="sm" color="gray.600">Paper {request.paperName || "-"} · Size {request.jobSize || "-"} · {request.sheetQuantity} sheets</Text>
        </Flex>
        {request.requirements && (
          <Box mt={3} p={3} bg="gray.50" borderRadius="md"><Text fontSize="sm" whiteSpace="pre-wrap">{request.requirements}</Text></Box>
        )}

        <Heading size="xs" mt={5} mb={2} color="gray.700">What is asked</Heading>
        <Details kind={page.kind} request={request} />

        <Heading size="xs" mt={5} mb={2} color="gray.700">Products</Heading>
        <Box overflowX="auto" borderWidth="1px" borderColor="gray.200" borderRadius="md">
          <Table size="sm">
            <Thead bg="blue.50"><Tr><Th>Art Work</Th><Th>Design No</Th><Th>Product</Th><Th isNumeric>UPS</Th></Tr></Thead>
            <Tbody>
              {(request.products || []).map((p) => (
                <Tr key={p.artworkNumber}><Td>{p.artworkNumber}</Td><Td>{p.designNumber || "-"}</Td><Td>{p.productName}</Td><Td isNumeric>{p.ups}</Td></Tr>
              ))}
            </Tbody>
          </Table>
        </Box>

        {(page.responses.length > 0 || page.review) && (
          <>
            <Heading size="xs" mt={5} mb={2} color="gray.700">Replies</Heading>
            <VStack align="stretch" spacing={2} data-testid="step-replies">
              {page.responses.map((r, i) => (
                <Box key={i} p={3} borderWidth="1px" borderColor="gray.200" borderRadius="md">
                  <HStack justify="space-between"><Text fontSize="sm" fontWeight="600">{r.answer === "ready" ? "Ready" : "Needs a change"}</Text><Text fontSize="xs" color="gray.500">{when(r.receivedAt)}</Text></HStack>
                  <Text fontSize="sm" whiteSpace="pre-wrap">{r.message}</Text>
                  {r.attachmentUrl && <Link href={r.attachmentUrl} isExternal fontSize="sm" color="blue.600">Attachment</Link>}
                </Box>
              ))}
              {page.review && (
                <Box p={3} borderWidth="1px" borderColor="gray.300" borderRadius="md" bg="gray.50">
                  <HStack justify="space-between">
                    <Text fontSize="sm" fontWeight="600">Designer: {page.review.decision === "approved" ? "Approved" : page.review.decision === "rejected" ? "Rejected" : "Needs corrections"}</Text>
                    <Text fontSize="xs" color="gray.500">{when(page.review.decidedAt)}</Text>
                  </HStack>
                  {page.review.comments && <Text fontSize="sm" whiteSpace="pre-wrap">{page.review.comments}</Text>}
                  {page.review.fileUrl && <Link href={page.review.fileUrl} isExternal fontSize="sm" color="blue.600">File</Link>}
                </Box>
              )}
            </VStack>
          </>
        )}

        <Divider my={5} />
        <Heading size="xs" mb={3} color="gray.700">Your reply</Heading>
        <VStack align="stretch" spacing={3}>
          <RadioGroup value={answer} onChange={setAnswer} isDisabled={!link.canRespond}>
            <HStack spacing={6}><Radio value="ready">Ready</Radio><Radio value="needs_change">Needs a change</Radio></HStack>
          </RadioGroup>
          <FormControl isRequired isDisabled={!link.canRespond}>
            <FormLabel fontSize="sm">Message</FormLabel>
            <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={2000} data-testid="step-message" />
          </FormControl>
          <FormControl isDisabled={!link.canRespond}>
            <FormLabel fontSize="sm">File link (optional)</FormLabel>
            <Input value={attachmentUrl} onChange={(e) => setAttachmentUrl(e.target.value)} placeholder="https://" data-testid="step-attachment" />
          </FormControl>
          {sendError && <Text fontSize="sm" color="red.600" data-testid="step-send-error">{sendError}</Text>}
          <Flex justify="flex-end">
            <Tooltip label={blocked} isDisabled={!blocked} hasArrow>
              <span>
                <Button colorScheme="blue" size="sm" onClick={send} isLoading={sending} isDisabled={!!blocked} data-testid="step-send">Send reply</Button>
              </span>
            </Tooltip>
          </Flex>
        </VStack>
      </Box>
    </Shell>
  );
}

function Shell({ kindLabel, children }) {
  return (
    <Box minH="100vh" bg="#F4F6F9" py={{ base: 4, md: 10 }} px={4}>
      <Box maxW="1000px" mx="auto">
        <Flex align="center" justify="space-between" mb={4} gap={3} wrap="wrap">
          <img src={logo} alt="" style={{ height: 34 }} />
          <Text fontSize="sm" color="gray.500">{kindLabel || "Process approval"}</Text>
        </Flex>
        {children}
      </Box>
    </Box>
  );
}
