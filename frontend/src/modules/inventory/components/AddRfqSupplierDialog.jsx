import { useEffect, useMemo, useState } from "react";
import {
  Alert,
  AlertIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormErrorMessage,
  FormLabel,
  HStack,
  Input,
  InputGroup,
  InputLeftElement,
  Modal,
  ModalBody,
  ModalCloseButton,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalOverlay,
  Radio,
  RadioGroup,
  Spinner,
  Stack,
  Text,
} from "@chakra-ui/react";
import { FiSearch } from "react-icons/fi";
import { supplierService } from "../../../api/services";
import { vendorRFQService } from "../../../api/services/inventoryModule.service";
import SendChannelOptions from "./SendChannelOptions";
import { companyTimeZone, zoneLabel } from "../../../utils/companyTime";

const IST = () => new Intl.DateTimeFormat("en-IN", { timeZone: companyTimeZone(), day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
const ist = (v) => (v ? `${IST().format(new Date(v))} ${zoneLabel()}` : "-");
const emailOf = (s) => s?.email || s?.concernPersonEmail || "";
const idOf = (v) => String(v?._id || v || "");

// datetime-local value in the browser's time zone
const toLocalInput = (date) => {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * Add one or more suppliers to an RFQ that was already sent (a supplier was missed).
 * They get the same items, quantities and deadline; a passed deadline must be moved first.
 *
 * @param {Object} rfq - RFQ with populated suppliers.supplier
 * @param {Object} emailStatus - result of vendorRFQService.getEmailStatus()
 * @param {String} preselectId - supplier id to tick when the dialog opens (e.g. "Add back")
 */
export default function AddRfqSupplierDialog({ isOpen, onClose, rfq, emailStatus, preselectId, onAdded }) {
  const [options, setOptions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState([]);
  const [sendVia, setSendVia] = useState("email");
  const [changeDeadline, setChangeDeadline] = useState(false);
  const [deadline, setDeadline] = useState("");
  const [notifyExisting, setNotifyExisting] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const canEmail = !!emailStatus?.canEmail;
  const deadlinePassed = rfq?.validUntil ? new Date(rfq.validUntil) <= new Date() : true;
  const needsDeadline = deadlinePassed || changeDeadline;

  const entries = useMemo(() => rfq?.suppliers || [], [rfq]);
  const activeIds = useMemo(() => new Set(entries.filter((e) => e.responseStatus !== "withdrawn").map((e) => idOf(e.supplier))), [entries]);
  const withdrawnIds = useMemo(() => new Set(entries.filter((e) => e.responseStatus === "withdrawn").map((e) => idOf(e.supplier))), [entries]);
  const othersWaiting = entries.filter((e) => e.responseStatus === "pending" && !e.quoteReceived).length;

  useEffect(() => {
    if (!isOpen || !rfq) return;
    setSearch("");
    setSelected(preselectId ? [String(preselectId)] : []);
    setSendVia(emailStatus?.canEmail && emailStatus?.canWhatsApp ? "both" : emailStatus?.canEmail ? "email" : emailStatus?.canWhatsApp ? "whatsapp" : "manual");
    setChangeDeadline(false);
    setDeadline(toLocalInput(!deadlinePassed ? rfq.validUntil : Date.now() + 2 * 864e5));
    setNotifyExisting(true);
    setError("");
    const itemTypes = [...new Set((rfq.items || []).map((i) => i.itemType).filter(Boolean))];
    setLoading(true);
    supplierService
      .getByItemTypes(itemTypes.join(","))
      .then((res) => setOptions(Array.isArray(res?.data) ? res.data : []))
      .catch(() => setOptions([]))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, rfq?._id, preselectId]);

  // Suppliers that can be added: not already asked on this RFQ
  const available = useMemo(() => {
    const term = search.trim().toLowerCase();
    return options
      .filter((s) => !activeIds.has(idOf(s)))
      .filter((s) => !term || [s.supplierName, s.supplierCode, emailOf(s)].some((v) => String(v || "").toLowerCase().includes(term)))
      .sort((a, b) => String(a.supplierName).localeCompare(String(b.supplierName)));
  }, [options, activeIds, search]);

  const chosen = options.filter((s) => selected.includes(idOf(s)));
  const toggle = (id) => {
    setError("");
    setSelected((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  };

  const handleSave = async () => {
    if (!selected.length) {
      setError("Choose at least one supplier");
      return;
    }
    let validUntil;
    if (needsDeadline) {
      const when = new Date(deadline);
      if (!deadline || Number.isNaN(when.getTime()) || when <= new Date()) {
        setError("Choose a new deadline in the future");
        return;
      }
      validUntil = when.toISOString();
    }
    setSaving(true);
    setError("");
    try {
      const res = await vendorRFQService.addSuppliers(rfq._id, {
        supplierIds: selected,
        sendVia,
        ...(validUntil ? { validUntil, notifyExisting: canEmail && notifyExisting } : {}),
      });
      onAdded?.(res);
    } catch (err) {
      setError(err.message || "Could not add the supplier");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => !saving && onClose()} isCentered size="lg" scrollBehavior="inside">
      <ModalOverlay />
      <ModalContent>
        <ModalHeader fontSize="md" pb={1}>Add supplier to {rfq?.rfqNumber}</ModalHeader>
        <Text px={6} fontSize="xs" color="gray.500">They get the same items, quantities and deadline as the other suppliers.</Text>
        <ModalCloseButton isDisabled={saving} />
        <ModalBody pt={4}>
          {/* Supplier picker */}
          <InputGroup size="sm" mb={2}>
            <InputLeftElement pointerEvents="none"><FiSearch color="#A0AEC0" /></InputLeftElement>
            <Input placeholder="Search supplier" value={search} onChange={(e) => setSearch(e.target.value)} borderRadius="md" />
          </InputGroup>
          <Box border="1px solid" borderColor="gray.200" borderRadius="md" maxH="220px" overflowY="auto">
            {loading ? (
              <HStack py={6} justify="center"><Spinner size="sm" /><Text fontSize="sm">Loading suppliers…</Text></HStack>
            ) : available.length === 0 ? (
              <Text fontSize="sm" color="gray.500" textAlign="center" py={6}>
                {search ? "No supplier matches the search" : "Every supplier for these items is already on this RFQ. To ask a new supplier, add it in Masters → Supplier first."}
              </Text>
            ) : (
              available.map((s) => {
                const id = idOf(s);
                const isChecked = selected.includes(id);
                return (
                  <HStack
                    key={id}
                    px={3}
                    py={2}
                    spacing={3}
                    cursor="pointer"
                    bg={isChecked ? "blue.50" : "white"}
                    _hover={{ bg: isChecked ? "blue.50" : "gray.50" }}
                    borderBottom="1px solid"
                    borderColor="gray.100"
                    onClick={() => toggle(id)}
                  >
                    <Checkbox isChecked={isChecked} pointerEvents="none" />
                    <Box minW={0} flex={1}>
                      <HStack spacing={2}>
                        <Text fontSize="sm" fontWeight="500" noOfLines={1}>{s.supplierName}</Text>
                        {withdrawnIds.has(id) && <Badge fontSize="10px" textTransform="none" colorScheme="gray">Withdrawn earlier</Badge>}
                      </HStack>
                      <Text fontSize="xs" color={emailOf(s) ? "gray.500" : "orange.500"} noOfLines={1}>{emailOf(s) || "No email in supplier master"}</Text>
                    </Box>
                  </HStack>
                );
              })
            )}
          </Box>
          <Text fontSize="xs" color="gray.500" mt={1}>{selected.length ? `${selected.length} selected` : "Select one or more suppliers"}</Text>

          {/* How to send */}
          <Text fontSize="sm" fontWeight="600" mt={4} mb={2}>How should they get the RFQ?</Text>
          <SendChannelOptions value={sendVia} onChange={setSendVia} status={emailStatus} recipients={chosen} what="RFQ" />

          {/* Deadline */}
          <Box mt={4} borderWidth="1px" borderRadius="md" px={3} py={2.5} borderColor={deadlinePassed ? "orange.300" : "gray.200"} bg={deadlinePassed ? "orange.50" : "white"}>
            <Text fontSize="sm">
              <Text as="span" color="gray.500">Response deadline: </Text>
              <Text as="span" fontWeight="500" color={deadlinePassed ? "red.600" : "gray.800"}>{ist(rfq?.validUntil)}</Text>
              {deadlinePassed && <Text as="span" color="red.600"> · passed</Text>}
            </Text>
            {deadlinePassed ? (
              <Text fontSize="xs" color="orange.700" mt={1}>The deadline has passed. Set a new one so the new supplier has time to quote.</Text>
            ) : (
              <Checkbox size="sm" mt={2} isChecked={changeDeadline} onChange={(e) => setChangeDeadline(e.target.checked)}>
                Give more time (change the deadline)
              </Checkbox>
            )}
            {needsDeadline && (
              <FormControl mt={2}>
                <FormLabel fontSize="xs" mb={1}>New deadline</FormLabel>
                <Input type="datetime-local" size="sm" bg="white" value={deadline} min={toLocalInput(Date.now())} onChange={(e) => { setDeadline(e.target.value); setError(""); }} />
                {othersWaiting > 0 && canEmail && (
                  <Checkbox size="sm" mt={2} isChecked={notifyExisting} onChange={(e) => setNotifyExisting(e.target.checked)}>
                    Email the new deadline to the other suppliers
                  </Checkbox>
                )}
              </FormControl>
            )}
          </Box>

          {error && (
            <FormControl isInvalid mt={3}>
              <FormErrorMessage mt={0}>{error}</FormErrorMessage>
            </FormControl>
          )}
          {!loading && options.length === 0 && (
            <Alert status="info" variant="subtle" fontSize="xs" mt={3} borderRadius="md">
              <AlertIcon boxSize={4} />
              No active supplier is set up for these item types. Add the supplier in Masters → Supplier first.
            </Alert>
          )}
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="ghost" onClick={onClose} isDisabled={saving}>Cancel</Button>
          <Button size="sm" colorScheme="blue" onClick={handleSave} isLoading={saving} isDisabled={loading || !selected.length}>
            {selected.length > 1 ? `Add ${selected.length} suppliers` : "Add supplier"}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
