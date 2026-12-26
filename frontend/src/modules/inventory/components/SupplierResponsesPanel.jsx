import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  Flex,
  FormControl,
  FormErrorMessage,
  FormLabel,
  HStack,
  IconButton,
  Input,
  InputGroup,
  InputRightElement,
  Menu,
  MenuButton,
  MenuDivider,
  MenuItem,
  MenuList,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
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
import {
  FiBell,
  FiCalendar,
  FiCopy,
  FiEdit2,
  FiExternalLink,
  FiMail,
  FiMessageCircle,
  FiMoreVertical,
  FiRefreshCw,
  FiUserMinus,
  FiUserPlus,
} from "react-icons/fi";
import { vendorRFQService } from "../../../api/services/inventoryModule.service";
import AddRfqSupplierDialog from "./AddRfqSupplierDialog";
import { whatsappReadiness } from "./sendChannels";
import useWhatsAppOn, { WHATSAPP_OFF } from "../hooks/useWhatsAppOn";
import { formatMoney, isLowestQuote, leadTimeLines, leadTimeText, lowestCompleteTotal, partyNameOf, responseOf } from "../utils/quoteCompare.js";

const WA_REACHED = ["sent", "delivered", "read"];
// WhatsApp line under the status: ticks like on the phone
const waLine = (entry, shortDate) => {
  const s = entry.waStatus;
  if (s === "read") return { ticks: "✓✓", color: "blue.500", text: `Read on WhatsApp ${shortDate(entry.waReadAt)}` };
  if (s === "delivered") return { ticks: "✓✓", color: "gray.500", text: `Delivered on WhatsApp ${shortDate(entry.waDeliveredAt)}` };
  if (s === "sent") return { ticks: "✓", color: "gray.500", text: `Sent on WhatsApp ${shortDate(entry.waSentAt)}` };
  if (s === "failed") return { ticks: "!", color: "red.500", text: `WhatsApp failed: ${entry.waError || ""}` };
  // Queued with the Send button, going out in the background (the page refreshes until it is sent)
  if (s === "sending") return { ticks: "…", color: "gray.500", text: "Sending on WhatsApp…" };
  if (s === "waiting") return { ticks: "…", color: "orange.500", text: "Waiting for WhatsApp to connect" };
  if (entry.waError) return { ticks: "!", color: "orange.500", text: `Not sent on WhatsApp: ${entry.waError}` };
  // Nothing was made for WhatsApp although there is somewhere to send it: the supplier has not agreed
  const to = entry.supplier;
  if (s === "not_sent" && (to?.whatsappGroupId || to?.whatsappNumber) && !to?.whatsappConsent?.given) {
    return { ticks: "!", color: "orange.500", text: "Not sent on WhatsApp: tick the agreement on the supplier" };
  }
  return null;
};
import { useCustomToast } from "../../../hooks/useCustomToast";
import { usePermission } from "../../../hooks/usePermission";
import { companyTimeZone, zoneLabel } from "../../../utils/companyTime";

const IST = () => new Intl.DateTimeFormat("en-IN", {
  timeZone: companyTimeZone(),
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const ist = (v) => (v ? `${IST().format(new Date(v))} ${zoneLabel()}` : "-");
const inr = formatMoney;

const timeLeft = (deadline, now) => {
  const ms = new Date(deadline).getTime() - now;
  if (ms <= 0) return { text: "Deadline passed", over: true };
  const mins = Math.floor(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return { text: `${d ? `${d}d ` : ""}${h ? `${h}h ` : ""}${d ? "" : `${m}m `}left`, over: false };
};

// datetime-local value in the browser's time zone
const toLocalInput = (date) => {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const whatsappNumber = (supplier) => {
  const digits = String(supplier?.concernPersonPhoneNo || supplier?.phoneNo || "").replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return "";
};

const OPEN_STATUSES = ["sent", "partially_received", "all_received"];

/**
 * Supplier responses of a sent RFQ: email delivery, link opened, quoted / declined, quote totals,
 * and the buyer's tools (copy / WhatsApp link, reminders, resend, replace link, change deadline).
 */
export default function SupplierResponsesPanel({ rfq, readOnly = false, onEnterQuote, onEditQuote, onChanged }) {
  const { showSuccess, showError, showWarning } = useCustomToast();
  const { hasPermission } = usePermission();
  const canAct = !readOnly && hasPermission("vendorRFQ_update");
  const [emailStatus, setEmailStatus] = useState(null);
  const [busy, setBusy] = useState(null); // key of the running action
  const [now, setNow] = useState(Date.now());
  const [linkDialog, setLinkDialog] = useState(null); // { supplierName, url, publicUrlConfigured }
  const [deadlineDialog, setDeadlineDialog] = useState(null); // { value, reason, notify, error }
  const [replaceTarget, setReplaceTarget] = useState(null); // supplier entry
  const [addDialog, setAddDialog] = useState(null); // { preselectId }
  const [withdrawDialog, setWithdrawDialog] = useState(null); // { entry, reason, notify, error }

  // Withdrawn suppliers are listed last; they no longer count in the responses
  const allEntries = useMemo(() => rfq?.suppliers || [], [rfq]);
  const suppliers = useMemo(() => allEntries.filter((s) => s.responseStatus !== "withdrawn"), [allEntries]);
  const withdrawn = useMemo(() => allEntries.filter((s) => s.responseStatus === "withdrawn"), [allEntries]);
  const isOpen = OPEN_STATUSES.includes(rfq?.rfqStatus);
  const deadline = rfq?.validUntil;
  const left = deadline ? timeLeft(deadline, now) : null;

  useEffect(() => {
    vendorRFQService.getEmailStatus().then((res) => setEmailStatus(res?.data || null)).catch(() => setEmailStatus(null));
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(timer);
  }, []);

  const counts = suppliers.reduce(
    (acc, s) => ({ ...acc, [responseOf(s)]: acc[responseOf(s)] + 1 }),
    { quoted: 0, declined: 0, pending: 0 }
  );
  // Reminders go by email and/or WhatsApp, wherever the supplier was reached
  const pendingEmailable = suppliers.filter((s) => responseOf(s) === "pending" && (s.emailStatus === "sent" || WA_REACHED.includes(s.waStatus))).length;
  const canEmail = !!emailStatus?.canEmail;
  const canRemind = canEmail || !!emailStatus?.canWhatsApp;
  const whatsappOn = useWhatsAppOn();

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

  const handleCopyLink = (entry) =>
    run(`copy-${entry._id}`, async () => {
      const res = await vendorRFQService.getSupplierLink(rfq._id, entry._id);
      const info = { supplierName: entry.supplier?.supplierName, ...res.data };
      const copied = await copyText(info.url);
      setLinkDialog({ ...info, copied });
    });

  const handleWhatsApp = (entry) =>
    run(`wa-${entry._id}`, async () => {
      const res = await vendorRFQService.getSupplierLink(rfq._id, entry._id);
      const message = `Dear ${entry.supplier?.supplierName || "Supplier"}, please submit your quotation for ${rfq.rfqNumber} before ${ist(deadline)}: ${res.data.url}`;
      const phone = whatsappNumber(entry.supplier);
      window.open(`https://wa.me/${phone}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
    });

  const handleOpenLink = (entry) =>
    run(`open-${entry._id}`, async () => {
      const res = await vendorRFQService.getSupplierLink(rfq._id, entry._id);
      window.open(res.data.url, "_blank", "noopener,noreferrer");
    });

  const handleRemind = (entry) =>
    run(entry ? `remind-${entry._id}` : "remind-all", async () => {
      const res = await vendorRFQService.remind(rfq._id, entry ? [entry._id] : []);
      const { sent, failed, results = [] } = res.data || {};
      if (sent && !failed) showSuccess("Reminder sent", res.message);
      else if (sent) showWarning("Partly sent", res.message);
      else showWarning("Not sent", results[0]?.error || res.message);
      onChanged?.();
    });

  const handleWhatsAppSend = (entry) =>
    run(`wa-send-${entry._id}`, async () => {
      const res = await vendorRFQService.sendWhatsApp(rfq._id, entry._id);
      showSuccess("Sent on WhatsApp", res.message);
      onChanged?.();
    });

  const handleResend = (entry) =>
    run(`resend-${entry._id}`, async () => {
      const res = await vendorRFQService.resendEmail(rfq._id, entry._id);
      showSuccess("Email sent", res.message);
      onChanged?.();
    });

  const handleAdded = (res) => {
    setAddDialog(null);
    const e = res?.data?.email;
    if (e?.failed) showWarning("Supplier added", res.message);
    else showSuccess("Supplier added", res.message);
    onChanged?.();
  };

  const handleWithdraw = () =>
    run("withdraw", async () => {
      const { entry, reason, notify } = withdrawDialog;
      try {
        // Only email when the box was shown (supplier was emailed, email set up) and left ticked
        const notifySupplier = canEmail && entry.emailStatus === "sent" && !!notify;
        const res = await vendorRFQService.withdrawSupplier(rfq._id, entry._id, { reason: reason.trim(), notifySupplier });
        setWithdrawDialog(null);
        if (res.data?.email && !res.data.email.success) showWarning("Supplier withdrawn", res.message);
        else showSuccess("Supplier withdrawn", res.message);
        onChanged?.();
      } catch (error) {
        setWithdrawDialog((d) => ({ ...d, error: error.message }));
      }
    });

  const handleReplaceLink = () =>
    run("replace", async () => {
      const entry = replaceTarget;
      const res = await vendorRFQService.regenerateSupplierLink(rfq._id, entry._id, { sendEmail: canEmail && !!entry.supplier?.email });
      setReplaceTarget(null);
      const emailed = res.data?.email?.success;
      showSuccess("New link created", emailed ? "The old link stopped working and the new link was emailed." : "The old link stopped working. Share the new link with the supplier.");
      if (!emailed) {
        const copied = await copyText(res.data.url);
        setLinkDialog({ supplierName: entry.supplier?.supplierName, url: res.data.url, publicUrlConfigured: emailStatus?.publicUrlConfigured, copied });
      }
      onChanged?.();
    });

  const openDeadlineDialog = () =>
    setDeadlineDialog({
      value: toLocalInput(deadline && new Date(deadline) > new Date() ? deadline : Date.now() + 2 * 864e5),
      reason: "",
      notify: true,
      error: "",
    });

  const handleDeadline = () =>
    run("deadline", async () => {
      const when = new Date(deadlineDialog.value);
      if (Number.isNaN(when.getTime()) || when <= new Date()) {
        setDeadlineDialog((d) => ({ ...d, error: "Choose a date and time in the future" }));
        return;
      }
      try {
        const res = await vendorRFQService.changeDeadline(rfq._id, {
          validUntil: when.toISOString(),
          reason: deadlineDialog.reason.trim(),
          // No email when email is not set up (the box is then disabled but still ticked) or the user unticked it
          notifySuppliers: canEmail && !!deadlineDialog.notify,
        });
        setDeadlineDialog(null);
        showSuccess("Deadline updated", res.message);
        onChanged?.();
      } catch (error) {
        setDeadlineDialog((d) => ({ ...d, error: error.message }));
      }
    });

  if (!rfq) return null;

  const responded = counts.quoted + counts.declined;
  // "Lowest" = same rule as the comparison: the cheapest quote that prices every item (utils/quoteCompare.js)
  const quotesIn = suppliers.map((s) => (s.quoteId && typeof s.quoteId === "object" ? s.quoteId : null)).filter(Boolean);
  const lowestTotal = lowestCompleteTotal(quotesIn, rfq?.items || []);
  const shortDate = (v) => ist(v).replace(/, \d{4}/, "").replace(` ${zoneLabel()}`, "");

  return (
    <Box w="100%">
      {/* Header */}
      <Flex justify="space-between" align={{ base: "stretch", md: "center" }} direction={{ base: "column", md: "row" }} gap={3} mb={3}>
        <Box minW={0}>
          <Text fontWeight="600" fontSize="md" color="gray.800">Supplier responses</Text>
          <Text fontSize="sm" color="gray.500">
            {responded} of {suppliers.length} responded
            {counts.quoted > 0 && ` · ${counts.quoted} quoted`}
            {counts.declined > 0 && ` · ${counts.declined} declined`}
            {deadline && (
              <>
                {" · "}
                <Text as="span" color={left?.over ? "red.500" : "gray.600"} fontWeight="500">
                  {left?.over ? `Deadline passed (${shortDate(deadline)})` : isOpen ? `${left?.text} (${shortDate(deadline)})` : `Deadline ${shortDate(deadline)}`}
                </Text>
              </>
            )}
          </Text>
          <Box mt={2} h="6px" w={{ base: "100%", md: "260px" }} bg="gray.100" borderRadius="full" overflow="hidden" display="flex">
            <Box h="100%" bg="green.400" w={`${suppliers.length ? (counts.quoted / suppliers.length) * 100 : 0}%`} />
            <Box h="100%" bg="red.300" w={`${suppliers.length ? (counts.declined / suppliers.length) * 100 : 0}%`} />
          </Box>
        </Box>
        {canAct && isOpen && (
          <HStack spacing={2} flexShrink={0} flexWrap="wrap">
            <Tooltip
              hasArrow
              label={!canRemind ? "Email and WhatsApp are not set up on the server" : !pendingEmailable ? "No supplier reached by email or WhatsApp is waiting" : left?.over ? "The deadline has passed" : "Remind every supplier that has not responded (by email and/or WhatsApp, where each was reached)"}
            >
              <span>
                <Button
                  size="sm"
                  leftIcon={<FiBell />}
                  variant="outline"
                  onClick={() => handleRemind(null)}
                  isLoading={busy === "remind-all"}
                  isDisabled={!canRemind || !pendingEmailable || left?.over || !!busy}
                >
                  Remind{pendingEmailable ? ` (${pendingEmailable})` : ""}
                </Button>
              </span>
            </Tooltip>
            <Button size="sm" leftIcon={<FiCalendar />} variant="outline" onClick={openDeadlineDialog} isDisabled={!!busy}>
              {left?.over ? "Extend deadline" : "Change deadline"}
            </Button>
            <Button size="sm" leftIcon={<FiUserPlus />} colorScheme="blue" variant="outline" onClick={() => setAddDialog({ preselectId: null })} isDisabled={!!busy}>
              Add supplier
            </Button>
          </HStack>
        )}
      </Flex>

      {canAct && isOpen && emailStatus && !emailStatus.canEmail && (
        <Alert status="info" variant="subtle" fontSize="sm" py={2} mb={3} borderRadius="md">
          <AlertIcon boxSize={4} />
          {emailStatus.emailConfigured
            ? "Email is set up, but the public address for supplier links (PUBLIC_APP_URL) is not set yet, so emails cannot include a working link."
            : "Email is not set up on the server yet. Share each supplier's quotation link from the ⋮ menu (copy or WhatsApp)."}
        </Alert>
      )}

      <Box overflowX="auto" border="1px solid" borderColor="gray.200" borderRadius="lg">
        <Table size="sm" variant="simple">
          <Thead bg="gray.50">
            <Tr>
              {["Supplier", "Status", "Quote total", "Lead time", ""].map((h, i) => (
                <Th key={h || i} fontSize="11px" py={2.5} color="gray.500" textTransform="none" letterSpacing="normal" fontWeight="600" isNumeric={i === 2} textAlign={i === 4 ? "right" : undefined}>
                  {h}
                </Th>
              ))}
            </Tr>
          </Thead>
          <Tbody>
            {[...suppliers, ...withdrawn].map((entry) => {
              const supplier = entry.supplier || {};
              const quote = entry.quoteId && typeof entry.quoteId === "object" ? entry.quoteId : null;
              const response = responseOf(entry);
              const leadTime = quote ? leadTimeText(quote) : "";
              const leadTip = quote ? leadTimeLines(quote) : [];
              const viaLink = quote?.submittedVia === "vendor_link";
              const address = entry.email || supplier.email || supplier.concernPersonEmail;
              const isLowest = !!quote && isLowestQuote(quote, lowestTotal, rfq?.items || []);

              // One clear status line, with the supporting detail underneath
              let dot = "orange.400";
              let statusText = left?.over ? "No response" : "Awaiting response";
              let detail = "";
              if (response === "quoted") {
                dot = "green.500";
                statusText = viaLink ? "Quoted online" : "Quote entered";
                detail = `${shortDate(entry.respondedAt || quote?.createdAt)}${viaLink && quote?.submittedBy?.name ? ` · by ${quote.submittedBy.name}` : ""}${quote?.revision ? ` · revised ${quote.revision}×` : ""}`;
              } else if (response === "declined") {
                dot = "red.400";
                statusText = "Declined";
                detail = entry.declineReason || "";
              } else {
                if (left?.over) dot = "red.400";
                if (entry.emailStatus === "sending") detail = "Sending email…";
                else if (entry.emailStatus === "failed") detail = "Email failed";
                else if (entry.emailStatus === "no_email") detail = "No email address";
                else if (entry.emailStatus === "email_off") detail = "Not emailed: email is off on this server";
                else if (entry.emailStatus === "sent") detail = `Emailed ${shortDate(entry.emailSentAt)}`;
                else detail = "Not emailed";
                if (entry.firstViewedAt) detail += ` · opened ${entry.viewCount > 1 ? `${entry.viewCount}×` : shortDate(entry.lastViewedAt)}`;
                else if (entry.emailStatus === "sent") detail += " · not opened yet";
                if (entry.reminderCount) detail += ` · ${entry.reminderCount} reminder${entry.reminderCount === 1 ? "" : "s"}`;
              }
              if (response === "withdrawn") {
                dot = "gray.300";
                statusText = "Withdrawn";
                detail = `${shortDate(entry.withdrawnAt)}${entry.withdrawReason ? ` · ${entry.withdrawReason}` : ""}`;
              }
              const detailTip = entry.emailStatus === "failed" && response === "pending" ? entry.emailError : response === "declined" ? entry.declineReason : response === "withdrawn" ? entry.withdrawReason || null : null;
              const wa = response !== "withdrawn" ? waLine(entry, shortDate) : null;
              const waReady = whatsappReadiness(supplier, emailStatus).ok;
              const isOut = response === "withdrawn";

              return (
                <Tr key={entry._id} _hover={{ bg: "gray.50" }} opacity={isOut ? 0.65 : 1}>
                  <Td py={2.5}>
                    <HStack spacing={2}>
                      <Text fontSize="sm" fontWeight="500" color="gray.800" textDecoration={isOut ? "line-through" : "none"}>{partyNameOf(entry) || "Unknown supplier"}</Text>
                      {entry.addedAfterSend && !isOut && (
                        <Tooltip hasArrow label={`Added after the RFQ was sent · ${ist(entry.addedAt)}`}>
                          <Badge fontSize="10px" textTransform="none" colorScheme="blue" variant="subtle" cursor="help">Added later</Badge>
                        </Tooltip>
                      )}
                    </HStack>
                    <Text fontSize="xs" color={address ? "gray.500" : "orange.500"}>{address || "No email in supplier master"}</Text>
                  </Td>
                  <Td py={2.5}>
                    <HStack spacing={2} align="center">
                      <Box w="8px" h="8px" borderRadius="full" bg={dot} flexShrink={0} />
                      <Text fontSize="sm" color="gray.800">{statusText}</Text>
                    </HStack>
                    {wa && (
                      <Tooltip hasArrow label={entry.waError} isDisabled={!entry.waError}>
                        <Text fontSize="xs" color={entry.waStatus === "failed" ? "red.500" : "gray.500"} pl={4} noOfLines={1} maxW="280px">
                          <Text as="span" color={wa.color} fontWeight="700" letterSpacing="-2px" mr={1.5}>{wa.ticks}</Text>{wa.text}
                        </Text>
                      </Tooltip>
                    )}
                    {detail && (
                      <Tooltip hasArrow label={detailTip} isDisabled={!detailTip}>
                        <Text fontSize="xs" color={entry.emailStatus === "failed" && response === "pending" ? "red.500" : "gray.500"} pl={4} noOfLines={1} maxW="280px" cursor={detailTip ? "help" : "default"}>
                          {detail}
                        </Text>
                      </Tooltip>
                    )}
                  </Td>
                  <Td py={2.5} isNumeric>
                    {quote ? (
                      <>
                        <Text fontSize="sm" fontWeight="600" color="gray.800">{inr(quote.grandTotal)}</Text>
                        <HStack spacing={1} justify="flex-end">
                          {isLowest && <Badge colorScheme="green" variant="subtle" fontSize="10px" textTransform="none">Lowest</Badge>}
                          <Text fontSize="xs" color="gray.500">{quote.quoteNumber}</Text>
                        </HStack>
                        {/* Files the supplier attached on its quotation page (price list, specification sheet) */}
                        {(quote.attachments || []).map((file) => (
                          <Button
                            key={file._id}
                            size="xs"
                            variant="link"
                            colorScheme="blue"
                            fontWeight="normal"
                            maxW="200px"
                            display="block"
                            ml="auto"
                            noOfLines={1}
                            title={file.fileName}
                            onClick={() => vendorRFQService.downloadQuoteAttachment(quote._id, file).catch((error) => showError("Not downloaded", error.message))}
                          >
                            {file.fileName || "Attachment"}
                          </Button>
                        ))}
                      </>
                    ) : (
                      <Text fontSize="sm" color="gray.300">—</Text>
                    )}
                  </Td>
                  <Td py={2.5}>
                    <Tooltip
                      hasArrow
                      isDisabled={!leadTip.length}
                      label={<Box>{leadTip.map((line, i) => <Text key={i} fontSize="xs">{line}</Text>)}</Box>}
                    >
                      <Text as="span" fontSize="sm" color={leadTime ? "gray.700" : "gray.300"} whiteSpace="nowrap" cursor={leadTip.length ? "help" : "default"}>
                        {leadTime || "—"}
                      </Text>
                    </Tooltip>
                  </Td>
                  <Td py={2.5}>
                    <HStack spacing={1} justify="flex-end">
                      {canAct && isOpen && response !== "quoted" && !isOut && (
                        <Tooltip hasArrow label="Type in a quote received by phone, letter or email">
                          <Button size="xs" variant="ghost" colorScheme="blue" leftIcon={<FiEdit2 />} onClick={() => onEnterQuote?.(supplier)} isDisabled={!!busy}>Enter quote</Button>
                        </Tooltip>
                      )}
                      {canAct && isOpen && response === "quoted" && quote && (
                        <Button size="xs" variant="ghost" colorScheme="blue" leftIcon={<FiEdit2 />} onClick={() => onEditQuote?.(supplier, quote)} isDisabled={!!busy}>Edit</Button>
                      )}
                      {canAct && rfq.rfqStatus !== "draft" && (
                        <Menu placement="bottom-end" isLazy>
                          <MenuButton
                            as={IconButton}
                            size="xs"
                            variant="ghost"
                            icon={<FiMoreVertical />}
                            aria-label="More actions"
                            isLoading={!!busy && String(busy).endsWith(entry._id)}
                          />
                          {isOut ? (
                            <MenuList fontSize="sm" zIndex={20}>
                              <MenuItem icon={<FiUserPlus />} onClick={() => setAddDialog({ preselectId: supplier._id })} isDisabled={!isOpen}>Add back to RFQ</MenuItem>
                            </MenuList>
                          ) : (
                          <MenuList fontSize="sm" zIndex={20}>
                            <MenuItem icon={<FiCopy />} onClick={() => handleCopyLink(entry)}>Copy quotation link</MenuItem>
                            <Tooltip hasArrow placement="left" isDisabled={whatsappOn} label={WHATSAPP_OFF}>
                              <span>
                                <MenuItem icon={<FiMessageCircle />} onClick={() => handleWhatsApp(entry)} isDisabled={!isOpen || !whatsappOn}>Share link from my WhatsApp</MenuItem>
                              </span>
                            </Tooltip>
                            <MenuItem icon={<FiExternalLink />} onClick={() => handleOpenLink(entry)}>Open supplier page</MenuItem>
                            {isOpen && !left?.over && response !== "quoted" && (
                              <>
                                <MenuDivider />
                                {response === "pending" && (entry.emailStatus === "sent" || WA_REACHED.includes(entry.waStatus)) && (
                                  <MenuItem icon={<FiBell />} onClick={() => handleRemind(entry)} isDisabled={!canRemind}>Send reminder</MenuItem>
                                )}
                                <Tooltip hasArrow placement="left" isDisabled={waReady} label={whatsappReadiness(supplier, emailStatus).reason}>
                                  <span>
                                    <MenuItem icon={<FiMessageCircle />} onClick={() => handleWhatsAppSend(entry)} isDisabled={!waReady}>
                                      {WA_REACHED.includes(entry.waStatus) ? "Send RFQ on WhatsApp again" : "Send RFQ on WhatsApp"}
                                    </MenuItem>
                                  </span>
                                </Tooltip>
                                <MenuItem icon={<FiMail />} onClick={() => handleResend(entry)} isDisabled={!canEmail}>
                                  {entry.emailStatus === "failed" ? "Retry RFQ email" : entry.emailStatus === "sent" ? "Resend RFQ email" : "Email the RFQ"}
                                </MenuItem>
                              </>
                            )}
                            {isOpen && (
                              <>
                                <MenuDivider />
                                <MenuItem icon={<FiRefreshCw />} color="red.600" onClick={() => setReplaceTarget(entry)}>Replace link</MenuItem>
                                {response === "pending" && (
                                  <MenuItem
                                    icon={<FiUserMinus />}
                                    color="red.600"
                                    onClick={() => setWithdrawDialog({ entry, reason: "", notify: true, error: "" })}
                                  >
                                    Withdraw from RFQ
                                  </MenuItem>
                                )}
                              </>
                            )}
                          </MenuList>
                          )}
                        </Menu>
                      )}
                    </HStack>
                  </Td>
                </Tr>
              );
            })}
            {allEntries.length === 0 && (
              <Tr>
                <Td colSpan={5} textAlign="center" py={6}>
                  <Text fontSize="sm" color="gray.500">No suppliers in this RFQ</Text>
                </Td>
              </Tr>
            )}
          </Tbody>
        </Table>
      </Box>

      {/* Link dialog (also the fallback when the clipboard is not available) */}
      <Modal isOpen={!!linkDialog} onClose={() => setLinkDialog(null)} isCentered size="lg">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Quotation link · {linkDialog?.supplierName}</ModalHeader>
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
            {linkDialog && !linkDialog.publicUrlConfigured && (
              <Alert status="warning" fontSize="xs" mt={3} borderRadius="md">
                <AlertIcon boxSize={4} />
                The public address (PUBLIC_APP_URL) is not set, so this link only works on this computer.
              </Alert>
            )}
            <Text fontSize="xs" color="gray.500" mt={3}>
              This link is private to this supplier. Anyone with it can submit a quote for them, so share it only with the supplier.
            </Text>
          </ModalBody>
          <ModalFooter>
            <Button size="sm" onClick={() => setLinkDialog(null)}>Done</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Replace link confirmation */}
      <Modal isOpen={!!replaceTarget} onClose={() => busy !== "replace" && setReplaceTarget(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Replace quotation link?</ModalHeader>
          <ModalBody fontSize="sm">
            The current link of <b>{replaceTarget?.supplier?.supplierName}</b> will stop working at once. Use this when the link was sent to the wrong person.
            {canEmail && replaceTarget?.supplier?.email ? " The new link will be emailed to the supplier." : " You will need to share the new link yourself."}
            {replaceTarget && responseOf(replaceTarget) === "quoted" && " The quote already submitted stays as it is."}
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setReplaceTarget(null)} isDisabled={busy === "replace"}>Cancel</Button>
            <Button size="sm" colorScheme="red" onClick={handleReplaceLink} isLoading={busy === "replace"}>Replace link</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Add a supplier that was missed */}
      <AddRfqSupplierDialog
        isOpen={!!addDialog}
        onClose={() => setAddDialog(null)}
        rfq={rfq}
        emailStatus={emailStatus}
        preselectId={addDialog?.preselectId}
        onAdded={handleAdded}
      />

      {/* Withdraw a supplier */}
      <Modal isOpen={!!withdrawDialog} onClose={() => busy !== "withdraw" && setWithdrawDialog(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Withdraw {withdrawDialog?.entry?.supplier?.supplierName}?</ModalHeader>
          <ModalCloseButton isDisabled={busy === "withdraw"} />
          <ModalBody fontSize="sm">
            <Text mb={3}>
              This supplier will no longer be asked to quote. Their quotation page will say no quotation is needed, and they
              drop out of the response count. You can add them back later while the RFQ is open.
            </Text>
            <FormControl isInvalid={!!withdrawDialog?.error}>
              <FormLabel fontSize="sm">Reason (optional)</FormLabel>
              <Textarea
                size="sm"
                rows={2}
                maxLength={300}
                value={withdrawDialog?.reason || ""}
                onChange={(e) => setWithdrawDialog((d) => ({ ...d, reason: e.target.value, error: "" }))}
                placeholder="e.g. Sent to the wrong supplier"
              />
              <FormErrorMessage>{withdrawDialog?.error}</FormErrorMessage>
            </FormControl>
            {withdrawDialog?.entry?.emailStatus === "sent" && canEmail && (
              <Checkbox
                size="sm"
                mt={3}
                isChecked={!!withdrawDialog?.notify}
                onChange={(e) => setWithdrawDialog((d) => ({ ...d, notify: e.target.checked }))}
              >
                Email the supplier that the quotation is no longer needed
              </Checkbox>
            )}
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setWithdrawDialog(null)} isDisabled={busy === "withdraw"}>Cancel</Button>
            <Button size="sm" colorScheme="red" onClick={handleWithdraw} isLoading={busy === "withdraw"}>Withdraw</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      {/* Change deadline */}
      <Modal isOpen={!!deadlineDialog} onClose={() => busy !== "deadline" && setDeadlineDialog(null)} isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Change response deadline</ModalHeader>
          <ModalCloseButton isDisabled={busy === "deadline"} />
          <ModalBody>
            <Text fontSize="xs" color="gray.500" mb={3}>Current deadline: {ist(deadline)}</Text>
            <FormControl isInvalid={!!deadlineDialog?.error} mb={3}>
              <FormLabel fontSize="sm">New deadline</FormLabel>
              <Input
                type="datetime-local"
                size="sm"
                value={deadlineDialog?.value || ""}
                min={toLocalInput(Date.now())}
                onChange={(e) => setDeadlineDialog((d) => ({ ...d, value: e.target.value, error: "" }))}
              />
              <FormErrorMessage>{deadlineDialog?.error}</FormErrorMessage>
            </FormControl>
            <FormControl mb={3}>
              <FormLabel fontSize="sm">Reason (shown to suppliers)</FormLabel>
              <Textarea
                size="sm"
                rows={2}
                maxLength={300}
                value={deadlineDialog?.reason || ""}
                onChange={(e) => setDeadlineDialog((d) => ({ ...d, reason: e.target.value }))}
                placeholder="e.g. More time for the holidays"
              />
            </FormControl>
            <Checkbox
              size="sm"
              isChecked={!!deadlineDialog?.notify && canEmail}
              isDisabled={!canEmail}
              onChange={(e) => setDeadlineDialog((d) => ({ ...d, notify: e.target.checked }))}
            >
              Email the new deadline to suppliers that have not declined
            </Checkbox>
            {!canEmail && <Text fontSize="xs" color="gray.500" mt={1}>{emailStatus ? "Email is not set up, so suppliers will not be told automatically." : "Could not check the email settings: reload the page."}</Text>}
          </ModalBody>
          <ModalFooter gap={2}>
            <Button size="sm" variant="ghost" onClick={() => setDeadlineDialog(null)} isDisabled={busy === "deadline"}>Cancel</Button>
            <Button size="sm" colorScheme="blue" onClick={handleDeadline} isLoading={busy === "deadline"}>Save deadline</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
