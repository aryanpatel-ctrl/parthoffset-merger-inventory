import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Badge,
  Box,
  Button,
  Flex,
  FormControl,
  FormErrorMessage,
  FormLabel,
  HStack,
  Input,
  InputGroup,
  InputRightElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  SimpleGrid,
  Table,
  Tbody,
  Td,
  Text,
  Textarea,
  Th,
  Thead,
  Tooltip,
  Tr,
} from "@chakra-ui/react";
import { FiCopy, FiDownload, FiEdit3, FiMail, FiMessageCircle, FiSend, FiXCircle } from "react-icons/fi";
import { purchaseOrderService, vendorRFQService } from "../../../api/services/inventoryModule.service";
import { whatsappReadiness } from "./sendChannels";
import useWhatsAppOn, { WHATSAPP_OFF } from "../hooks/useWhatsAppOn";
import EmailPoAgainDialog from "./EmailPoAgainDialog";
import { supplierNameOf } from "../listConfigs";
import { isApprovedPoEditable, poLabelOf } from "../utils/docLifecycle";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { buildHeaders } from "../../../api/client";
import { API_BASE_URL } from "../../../config/constants";

const IST = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const ist = (v) => (v ? `${IST.format(new Date(v))} IST` : "-");
const day = (v) => (v ? DAY.format(new Date(v)) : "-");

const WITH_SUPPLIER = ["sent_to_vendor", "acknowledged", "supplier_rejected", "partially_received", "received"];
// A sent PO can be revised (change order) until goods arrive
const REVISABLE = ["sent_to_vendor", "acknowledged", "supplier_rejected"];
const inr = (v) => `₹${Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ANSWER = { confirmed: "Confirmed", declined: "Can't accept", pending: "No answer" };

/** The PDF of an earlier version, exactly as it was sent (built by the server from that version's snapshot) */
const downloadVersionPdf = async (po, revision) => {
  const response = await fetch(`${API_BASE_URL}/inventory/purchase-order/${po._id}/pdf?version=${revision}`, { headers: buildHeaders() });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.message || "Could not download the PDF");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = `${po.poNumber || "purchase-order"}${revision ? `-R${revision}` : ""}.pdf`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

const whatsappNumber = (phone) => {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return "";
};

/**
 * Supplier side of a PO: how it was sent, email delivery, link opened, the supplier's answer,
 * and the buyer's tools (email again, copy / WhatsApp link, PDF).
 * @param {boolean} showEdit - offer "Edit PO" for an approved PO not sent yet (the PO is shown read-only)
 * @param {boolean} readOnly - view mode of the PO page: only the PDF (the tools come with Edit; user decision 2026-10-23)
 * @param {boolean} workflowButtons - Revise / Send again / Cancel here; false on the PO page, which has them in its head
 */
export default function PoSupplierPanel({ po, onChanged, showEdit = false, readOnly = false, workflowButtons = true }) {
  const navigate = useNavigate();
  const { showSuccess, showError, showWarning } = useCustomToast();
  const { hasPermission } = usePermission();
  const [busy, setBusy] = useState(null);
  const [linkDialog, setLinkDialog] = useState(null);
  // { kind: "revise" | "reopen" | "cancel", text, error }
  const [dialog, setDialog] = useState(null);
  const [channelStatus, setChannelStatus] = useState(null);
  // An earlier version opened from VERSIONS ("View"): its lines and totals as they were sent
  const [versionView, setVersionView] = useState(null);
  // Hooks before the early return below (React's rules of hooks)
  const [emailAgainOpen, setEmailAgainOpen] = useState(false);
  const whatsappOn = useWhatsAppOn();
  useEffect(() => {
    vendorRFQService.getEmailStatus().then((res) => setChannelStatus(res?.data || null)).catch(() => setChannelStatus(null));
  }, []);
  if (!po?._id) return null;

  // Each tool is gated on the right its route needs (purchaseOrder.routes.js): change the PO / supplier link
  // (purchaseOrder_update), send / email / WhatsApp again, revise, send again unchanged (purchaseOrder_send), cancel
  // (purchaseOrder_cancel)
  const canAct = !readOnly && hasPermission("purchaseOrder_update");
  const canSend = !readOnly && hasPermission("purchaseOrder_send");
  const canCancel = !readOnly && hasPermission("purchaseOrder_cancel");
  const isWithSupplier = WITH_SUPPLIER.includes(po.poStatus);
  // A finished order's supplier link is closed (the server refuses a new one): no Copy link / Share then
  const linkOpen = !["received", "closed", "cancelled"].includes(po.poStatus);
  const isRejected = po.poStatus === "supplier_rejected";
  const canRevise = workflowButtons && canSend && REVISABLE.includes(po.poStatus);
  // Approved, not sent yet: edited directly (saving sends it back to draft), no revision needed
  const canEditApproved = workflowButtons && showEdit && canAct && isApprovedPoEditable(po);
  const response = po.supplierResponse?.status || "pending";
  const history = po.revisions || [];

  const run = async (key, fn) => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
    } catch (error) {
      showError("Not done", error.message || "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  const handlePdf = () => run("pdf", () => purchaseOrderService.downloadPdf(po._id, po.poNumber));
  const handleWhatsAppAgain = () =>
    run("wa-again", async () => {
      const res = await purchaseOrderService.resendWhatsApp(po._id);
      showSuccess("Sent on WhatsApp", res.message);
      onChanged?.();
    });
  const waReady = whatsappReadiness(po.supplier, channelStatus);
  const waText =
    po.waStatus === "read" ? `✓✓ Read ${ist(po.waReadAt)}`
      : po.waStatus === "delivered" ? `✓✓ Delivered ${ist(po.waDeliveredAt)}`
        : po.waStatus === "sent" ? `✓ Sent to ${String(po.waTo || "").endsWith("@g.us") ? "the WhatsApp group" : `+${po.waTo}`} · ${ist(po.waSentAt)}`
          : po.waStatus === "failed" ? `Failed: ${po.waError || ""}`
            // Queued with Send to supplier, going out in the background (the page refreshes until it is sent)
            : po.waStatus === "sending" ? "Sending…"
              : po.waStatus === "waiting" ? "Waiting for WhatsApp to connect: it goes by itself"
              : null;

  // Email PO again: a popup with To / CC (the CC can change, user request 2026-10-24); its state is with the others
  const handleResend = (cc) =>
    run("resend", async () => {
      const res = await purchaseOrderService.resendEmail(po._id, { cc });
      showSuccess("Email sent", res.message);
      setEmailAgainOpen(false);
      onChanged?.();
    });
  const handleCopy = () =>
    run("copy", async () => {
      const res = await purchaseOrderService.getSupplierLink(po._id);
      setLinkDialog({ url: res.data.url, copied: await copyText(res.data.url) });
    });
  const handleWhatsApp = () =>
    run("wa", async () => {
      const res = await purchaseOrderService.getSupplierLink(po._id);
      const text = `Dear ${supplierNameOf(po) || "Supplier"}, please find our purchase order ${poLabelOf(po)} here and confirm it with your delivery date: ${res.data.url}`;
      window.open(`https://wa.me/${whatsappNumber(po.contactPhone || po.supplier?.concernPersonPhoneNo || po.supplier?.phoneNo)}?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
    });

  const DIALOGS = {
    revise: {
      title: `Revise ${poLabelOf(po)}`,
      intro: `The version the supplier has is kept in the history. ${poLabelOf(po)} opens for editing as revision ${(po.revision || 0) + 1}; then submit it and send it again. The supplier must confirm the new version.`,
      label: "Reason for the revision (shown to the supplier)",
      placeholder: "e.g. Supplier revised the rate to ₹2.75 per sheet",
      min: 10,
      button: "Start revision",
      color: "orange",
    },
    reopen: {
      title: `Send ${poLabelOf(po)} again unchanged`,
      intro: "Use this when the problem was sorted out with the supplier (e.g. on the phone). The same order goes back to the supplier, who can confirm it.",
      label: "Note for the supplier",
      placeholder: "e.g. Rate agreed on the phone, please confirm",
      min: 5,
      button: "Send again",
      color: "blue",
    },
    cancel: {
      title: `Cancel ${poLabelOf(po)}?`,
      intro: "The order is cancelled and its quantity goes back to the requisition, so it can be ordered again.",
      label: "Reason",
      placeholder: "e.g. Supplier cannot supply, ordering elsewhere",
      min: 5,
      button: "Cancel PO",
      color: "red",
    },
  };

  const submitDialog = () =>
    run(dialog.kind, async () => {
      const cfg = DIALOGS[dialog.kind];
      const text = (dialog.text || "").trim();
      if (text.length < cfg.min) {
        setDialog((d) => ({ ...d, error: `At least ${cfg.min} characters` }));
        return;
      }
      try {
        if (dialog.kind === "revise") {
          const res = await purchaseOrderService.revise(po._id, { reason: text });
          setDialog(null);
          showSuccess("Revision started", res.message);
          navigate(`/admin/inventory/purchase-order/edit/${po._id}`);
          return;
        }
        if (dialog.kind === "reopen") {
          const res = await purchaseOrderService.reopen(po._id, { note: text });
          setDialog(null);
          if (res.data?.emailResult && !res.data.emailResult.success) showWarning("Sent again", res.message);
          else showSuccess("Sent again", res.message);
        } else {
          const res = await purchaseOrderService.cancel(po._id, { reason: text });
          setDialog(null);
          showSuccess("PO cancelled", res.message);
        }
        onChanged?.();
      } catch (error) {
        setDialog((d) => ({ ...d, error: error.message }));
      }
    });

  const responseBadge =
    isRejected ? <Badge colorScheme="red" textTransform="none">Rejected by supplier</Badge>
    : response === "confirmed" ? <Badge colorScheme="green" textTransform="none">Confirmed</Badge>
      : response === "declined" ? <Badge colorScheme="red" textTransform="none">Can't accept</Badge>
        : isWithSupplier ? <Badge colorScheme="blue" textTransform="none">Sent</Badge>
          : <Badge colorScheme="gray" textTransform="none">Not sent yet</Badge>;

  const emailText =
    po.sentVia === "manual" ? "Sent by the buyer (not emailed)"
      : po.emailStatus === "sending" ? "Sending the email…"
      : po.emailStatus === "sent" ? `Emailed to ${po.emailTo} · ${ist(po.emailSentAt)}${po.emailCount > 1 ? ` · ${po.emailCount} times` : ""}`
        : po.emailStatus === "failed" ? `Email to ${po.emailTo || "-"} failed: ${po.emailError || ""}`
          : "Not emailed";

  return (
    <Box mt={4} w="100%" bg="white" border="1px solid" borderColor="gray.200" borderRadius="md" p={4}>
      <Flex justify="space-between" align={{ base: "stretch", md: "center" }} direction={{ base: "column", md: "row" }} gap={3} mb={3}>
        <HStack spacing={2}>
          <Text fontWeight="600" fontSize="sm">Supplier</Text>
          {responseBadge}
          {po.revision > 0 && <Badge colorScheme="purple" variant="subtle" textTransform="none">Revision {po.revision}</Badge>}
        </HStack>
        <HStack spacing={2} flexWrap="wrap">
          <Button size="xs" variant="outline" leftIcon={<FiDownload />} onClick={handlePdf} isLoading={busy === "pdf"}>PDF</Button>
          {(canAct || canSend) && isWithSupplier && (
            <>
              {canSend && (
                <Tooltip hasArrow label="Email the PO and the confirm link again">
                  <Button size="xs" variant="outline" leftIcon={<FiMail />} onClick={() => setEmailAgainOpen(true)} isLoading={busy === "resend"} isDisabled={po.poStatus !== "sent_to_vendor" && po.poStatus !== "acknowledged"}>
                    Email PO again
                  </Button>
                </Tooltip>
              )}
              {canAct && linkOpen && <Button size="xs" variant="outline" leftIcon={<FiCopy />} onClick={handleCopy} isLoading={busy === "copy"}>Copy link</Button>}
              {canSend && (
                <Tooltip hasArrow isDisabled={waReady.ok} label={waReady.reason} shouldWrapChildren>
                  <Button size="xs" variant="outline" colorScheme="green" leftIcon={<FiMessageCircle />} onClick={handleWhatsAppAgain} isLoading={busy === "wa-again"} isDisabled={!waReady.ok || !["sent_to_vendor", "acknowledged"].includes(po.poStatus)}>
                    {po.waStatus && po.waStatus !== "not_sent" ? "WhatsApp PO again" : "Send on WhatsApp"}
                  </Button>
                </Tooltip>
              )}
              {canAct && linkOpen && (
                <Tooltip hasArrow label={whatsappOn ? "Opens WhatsApp on this computer with the link typed in (from your own number)" : WHATSAPP_OFF} shouldWrapChildren>
                  <Button size="xs" variant="ghost" leftIcon={<FiMessageCircle />} onClick={handleWhatsApp} isLoading={busy === "wa"} isDisabled={!whatsappOn}>Share on my WhatsApp</Button>
                </Tooltip>
              )}
            </>
          )}
          {canEditApproved && (
            <Tooltip hasArrow label="Change the order before it is sent. Saving the changes sends it back to draft; submit it again for approval.">
              <Button size="xs" variant="outline" colorScheme="orange" leftIcon={<FiEdit3 />} onClick={() => navigate(`/admin/inventory/purchase-order/edit/${po._id}`)}>Edit PO</Button>
            </Tooltip>
          )}
          {canRevise && !isRejected && (
            <Tooltip hasArrow label="Change the order (rate, quantity, date, terms). The supplier must confirm the new version.">
              <Button size="xs" variant="outline" colorScheme="orange" leftIcon={<FiEdit3 />} onClick={() => setDialog({ kind: "revise", text: "" })}>Revise PO</Button>
            </Tooltip>
          )}
        </HStack>
      </Flex>

      {/* Rejected by the supplier: the buyer decides what happens next */}
      {isRejected && (
        <Box border="1px solid" borderColor="red.200" bg="red.50" borderRadius="md" px={3} py={3} mb={3}>
          <Text fontSize="sm" fontWeight="600" color="red.700">
            {supplierNameOf(po) || "The supplier"} can't accept this order{po.revision ? ` (revision ${po.revision})` : ""}
          </Text>
          <Text fontSize="sm" color="red.700" mt={0.5}>
            “{po.supplierResponse?.reason || "-"}”{po.supplierResponse?.byName ? ` — ${po.supplierResponse.byName}` : ""}, {ist(po.supplierResponse?.at)}
          </Text>
          <Text fontSize="xs" color="gray.600" mt={1}>
            The supplier cannot confirm this version. Revise the order, send it again unchanged, or cancel it.
          </Text>
          {(canSend || canCancel) && workflowButtons && (
            <HStack spacing={2} mt={3} flexWrap="wrap">
              {canSend && <Button size="sm" colorScheme="orange" leftIcon={<FiEdit3 />} onClick={() => setDialog({ kind: "revise", text: "" })}>Revise PO</Button>}
              {canSend && <Button size="sm" variant="outline" leftIcon={<FiSend />} onClick={() => setDialog({ kind: "reopen", text: "" })}>Send again unchanged</Button>}
              {canCancel && <Button size="sm" variant="outline" colorScheme="red" leftIcon={<FiXCircle />} onClick={() => setDialog({ kind: "cancel", text: "" })}>Cancel PO</Button>}
            </HStack>
          )}
        </Box>
      )}

      <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3} fontSize="sm">
        <Box>
          <Text fontSize="xs" color="gray.500">Sent</Text>
          <Text color={po.emailStatus === "failed" ? "red.600" : "gray.800"}>{po.sentToVendorAt ? (po.sentVia === "whatsapp" && !["sent", "sending"].includes(po.emailStatus) ? (po.waStatus === "sending" ? "Sending on WhatsApp…" : "Sent on WhatsApp") : emailText) : "Not sent yet"}</Text>
          {waText && (
            <Tooltip hasArrow label={po.waError} isDisabled={po.waStatus !== "failed"}>
              <Text fontSize="xs" mt={0.5} color={po.waStatus === "failed" ? "red.600" : po.waStatus === "read" ? "blue.600" : "gray.600"}>WhatsApp: {waText}</Text>
            </Tooltip>
          )}
        </Box>
        <Box>
          <Text fontSize="xs" color="gray.500">Opened by supplier</Text>
          <Text>{po.supplierFirstViewedAt ? `${ist(po.supplierLastViewedAt || po.supplierFirstViewedAt)}${po.supplierViewCount > 1 ? ` · ${po.supplierViewCount} times` : ""}` : "Not opened yet"}</Text>
        </Box>
        <Box>
          <Text fontSize="xs" color="gray.500">Supplier's answer</Text>
          {response === "confirmed" && (
            <Text>
              Confirmed {ist(po.supplierResponse?.at)}{po.supplierResponse?.byName ? ` by ${po.supplierResponse.byName}` : ""}
              {po.confirmedDeliveryDate ? ` · delivery ${day(po.confirmedDeliveryDate)}` : ""}
              {po.vendorReferenceNo ? ` · order no. ${po.vendorReferenceNo}` : ""}
            </Text>
          )}
          {response === "declined" && (
            <Text color="red.600">Can't accept ({ist(po.supplierResponse?.at)})</Text>
          )}
          {response === "pending" && <Text color="gray.500">{isWithSupplier ? "No answer yet" : "-"}</Text>}
        </Box>
      </SimpleGrid>

      {/* Versions of the order */}
      {history.length > 0 && (
        <Box mt={4}>
          <Text fontSize="xs" color="gray.500" fontWeight="600" mb={1}>VERSIONS</Text>
          <Box overflowX="auto" border="1px solid" borderColor="gray.100" borderRadius="md">
            <Table size="sm">
              <Thead bg="gray.50">
                <Tr>
                  {["Version", "Total", "Sent", "Supplier's answer", "Replaced because", ""].map((h) => (
                    <Th key={h} fontSize="10px" textTransform="none" color="gray.500" py={2}>{h}</Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {history.map((v) => (
                  <Tr key={v.revision}>
                    <Td fontSize="xs">{v.revision ? `Revision ${v.revision}` : "Original"}</Td>
                    <Td fontSize="xs">{inr(v.totalAmount)}</Td>
                    <Td fontSize="xs">{v.sentToVendorAt ? day(v.sentToVendorAt) : "-"}</Td>
                    <Td fontSize="xs" color={v.supplierResponse?.status === "declined" ? "red.600" : undefined}>
                      {ANSWER[v.supplierResponse?.status] || "-"}{v.supplierResponse?.reason ? `: ${v.supplierResponse.reason}` : ""}
                    </Td>
                    <Td fontSize="xs">{v.replacedReason || "-"} <Text as="span" color="gray.400">· {day(v.replacedAt)}</Text></Td>
                    <Td fontSize="xs">
                      {v.snapshot && (
                        <Button size="xs" variant="link" colorScheme="blue" onClick={() => setVersionView(v)} data-testid={`po-view-version-${v.revision}`}>
                          View
                        </Button>
                      )}
                    </Td>
                  </Tr>
                ))}
                <Tr bg="purple.50">
                  <Td fontSize="xs" fontWeight="600">Revision {po.revision} (current)</Td>
                  <Td fontSize="xs" fontWeight="600">{inr(po.totalAmount)}</Td>
                  <Td fontSize="xs">{["draft", "pending_approval", "approved"].includes(po.poStatus) ? "Not sent yet" : day(po.sentToVendorAt)}</Td>
                  <Td fontSize="xs">{["draft", "pending_approval", "approved"].includes(po.poStatus) ? "-" : isRejected ? "Can't accept" : ANSWER[response]}</Td>
                  <Td fontSize="xs">-</Td>
                  <Td fontSize="xs" />
                </Tr>
              </Tbody>
            </Table>
          </Box>
        </Box>
      )}

      {/* Revise / send again / cancel */}
      <Modal isOpen={!!dialog} onClose={() => !busy && setDialog(null)} isCentered size="md">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">{dialog && DIALOGS[dialog.kind].title}</ModalHeader>
          <ModalCloseButton isDisabled={!!busy} />
          <ModalBody>
            <Text fontSize="sm" color="gray.600" mb={3}>{dialog && DIALOGS[dialog.kind].intro}</Text>
            <FormControl isInvalid={!!dialog?.error}>
              <FormLabel fontSize="sm">{dialog && DIALOGS[dialog.kind].label}</FormLabel>
              <Textarea
                size="sm"
                rows={3}
                maxLength={500}
                autoFocus
                value={dialog?.text || ""}
                placeholder={dialog && DIALOGS[dialog.kind].placeholder}
                onChange={(e) => setDialog((d) => ({ ...d, text: e.target.value, error: "" }))}
              />
              <FormErrorMessage>{dialog?.error}</FormErrorMessage>
            </FormControl>
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setDialog(null)} isDisabled={!!busy}>Back</Button>
            <Button size="sm" colorScheme={dialog ? DIALOGS[dialog.kind].color : "blue"} onClick={submitDialog} isLoading={!!dialog && busy === dialog.kind}>
              {dialog && DIALOGS[dialog.kind].button}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={!!linkDialog} onClose={() => setLinkDialog(null)} isCentered size="lg">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Supplier link · {poLabelOf(po)}</ModalHeader>
          <ModalCloseButton />
          <ModalBody>
            {linkDialog?.copied && <Text fontSize="sm" color="green.600" mb={2}>Copied to the clipboard.</Text>}
            <InputGroup size="sm">
              <Input value={linkDialog?.url || ""} isReadOnly onFocus={(e) => e.target.select()} pr="4.5rem" />
              <InputRightElement width="4.5rem">
                <Button
                  size="xs"
                  onClick={async () => {
                    const ok = await copyText(linkDialog.url);
                    setLinkDialog((d) => ({ ...d, copied: ok }));
                  }}
                >
                  Copy
                </Button>
              </InputRightElement>
            </InputGroup>
            <Text fontSize="xs" color="gray.500" mt={3}>The supplier sees this PO, downloads the PDF and confirms it. Share it only with the supplier.</Text>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" onClick={() => setLinkDialog(null)}>Done</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
      <PoVersionDialog
        po={po}
        version={versionView}
        onClose={() => setVersionView(null)}
        busy={busy === "version-pdf"}
        onPdf={(v) => run("version-pdf", () => downloadVersionPdf(po, v.revision))}
      />
      <EmailPoAgainDialog isOpen={emailAgainOpen} onClose={() => setEmailAgainOpen(false)} po={po} onConfirm={handleResend} sending={busy === "resend"} />
    </Box>
  );
}

/**
 * "View version N": an earlier version of the PO as it was sent (point-in-time rule 2026-10-24): the supplier details,
 * lines and totals kept in its snapshot, never today's figures; its PDF is built from the same snapshot.
 */
function PoVersionDialog({ po, version, onClose, onPdf, busy }) {
  const v = version?.snapshot || {};
  const label = version ? (version.revision ? `Revision ${version.revision}` : "Original order") : "";
  // A version kept before the party details were part of it (2026-10-24) has none: the PO's own are the only ones
  const supplierName = v.supplierSnapshot?.name || po.supplierSnapshot?.name || po.supplierName || po.supplier?.supplierName || "";
  const gstNo = "supplierGstNo" in v ? v.supplierGstNo : po.supplierGstNo;
  const interState = !!v.isInterState || Number(v.igstAmount) > 0;
  const totals = [
    ["Subtotal", v.subtotal],
    Number(v.discountAmount) > 0 ? ["Discount", -v.discountAmount] : null,
    ["Taxable value", v.taxableAmount],
    ...(interState ? [["IGST", v.igstAmount]] : [["CGST", v.cgstAmount], ["SGST", v.sgstAmount]]),
    Number(v.chargesAmount) > 0 ? ["Charges", v.chargesAmount] : null,
  ].filter(Boolean);
  return (
    <Modal isOpen={!!version} onClose={onClose} isCentered size="3xl" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md">{poLabelOf(po)} · {label} (as sent)</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3} fontSize="sm" mb={3}>
            <Box><Text fontSize="xs" color="gray.500">Supplier</Text><Text>{supplierName || "-"}</Text>{gstNo && <Text fontSize="xs" color="gray.600">GSTIN {gstNo}</Text>}</Box>
            <Box><Text fontSize="xs" color="gray.500">Sent</Text><Text>{version?.sentToVendorAt ? day(version.sentToVendorAt) : "-"}</Text></Box>
            <Box><Text fontSize="xs" color="gray.500">Expected delivery</Text><Text>{day(v.expectedDeliveryDate)}</Text></Box>
          </SimpleGrid>
          <Box overflowX="auto" border="1px solid" borderColor="gray.100" borderRadius="md">
            <Table size="sm">
              <Thead bg="gray.50">
                <Tr>
                  {["#", "Item", "HSN", "Qty", "Rate", "GST %", "Amount"].map((h) => (
                    <Th key={h} fontSize="10px" textTransform="none" color="gray.500" py={2} isNumeric={["Qty", "Rate", "GST %", "Amount"].includes(h)}>{h}</Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {(v.items || []).map((l, i) => (
                  <Tr key={l._id || i}>
                    <Td fontSize="xs">{i + 1}</Td>
                    <Td fontSize="xs">{l.itemName}</Td>
                    <Td fontSize="xs">{l.hsnCode || "-"}</Td>
                    <Td fontSize="xs" isNumeric>{Number(l.quantity || 0).toLocaleString("en-IN")} {l.unit}</Td>
                    <Td fontSize="xs" isNumeric>{inr(l.rate)}</Td>
                    <Td fontSize="xs" isNumeric>{l.gstPercent ?? 0}</Td>
                    <Td fontSize="xs" isNumeric>{inr(l.amount)}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
          <Box ml="auto" mt={3} maxW="280px" fontSize="sm">
            {totals.map(([k, val]) => (
              <Flex key={k} justify="space-between"><Text color="gray.500">{k}</Text><Text>{inr(val)}</Text></Flex>
            ))}
            <Flex justify="space-between" fontWeight="700" borderTop="1px solid" borderColor="gray.200" mt={1} pt={1}>
              <Text>Grand total</Text><Text>{inr(v.totalAmount ?? version?.totalAmount)}</Text>
            </Flex>
          </Box>
          {version?.replacedReason && <Text fontSize="xs" color="gray.500" mt={3}>Replaced on {day(version.replacedAt)}: {version.replacedReason}</Text>}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="outline" leftIcon={<FiDownload />} onClick={() => onPdf(version)} isLoading={busy}>PDF of this version</Button>
          <Button size="sm" onClick={onClose}>Close</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
