import { useCallback, useEffect, useState } from "react";
import {
  Badge, Box, Checkbox, Flex, FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  Select, SimpleGrid, Spinner, Text, Wrap, WrapItem,
} from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { CustomButton, CustomFormLabel } from "../../../shared/components/forms";
import { useCustomToast } from "../../../hooks/useCustomToast";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const messageOf = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
const EMPTY_ADDRESS = { addressTitle: "", addressType: "Billing", addressLine1: "", addressLine2: "", city: "", district: "", state: "", pincode: "", country: "India", gstin: "", phone: "", emailId: "", isShippingAddress: false, isPrimaryAddress: false };
const EMPTY_CONTACT = { firstName: "", lastName: "", designation: "", emailId: "", phone: "", mobileNo: "", purposes: ["general"], addressId: "", isPrimaryContact: false };

/** One card: its title line, the Primary / Disabled marks, its lines, Edit and Disable / Enable */
function Card({ title, marks, lines, canEdit, disabled, busy, onEdit, onToggle, testId }) {
  return (
    <Box border="1px solid" borderColor={disabled ? "gray.200" : "gray.300"} borderRadius="md" p={2} bg={disabled ? "gray.50" : "white"} opacity={disabled ? 0.7 : 1} data-testid={testId}>
      <Flex justify="space-between" align="start" gap={2}>
        <Box minW={0}>
          <Text fontSize="sm" fontWeight="600" noOfLines={1}>{title}</Text>
          <Wrap spacing={1} mt={0.5}>{marks.filter(Boolean).map((m) => <WrapItem key={m.label}><Badge colorScheme={m.color} fontSize="0.6rem">{m.label}</Badge></WrapItem>)}</Wrap>
        </Box>
        {canEdit && (
          <Flex gap={1} flexShrink={0}>
            <CustomButton variant="outline" style={small} isDisabled={busy} onClick={onEdit}>Edit</CustomButton>
            <CustomButton variant="outline" style={small} isDisabled={busy} onClick={onToggle}>{disabled ? "Enable" : "Disable"}</CustomButton>
          </Flex>
        )}
      </Flex>
      {lines.filter(Boolean).map((l, i) => <Text key={i} fontSize="xs" color="gray.700" mt={1} whiteSpace="pre-wrap">{l}</Text>)}
    </Box>
  );
}

/**
 * A supplier's or a client's Address & Contacts (report 2026-12-01 item 13), as ERPNext's Supplier and Customer forms
 * show them: address cards and contact cards, each with its Primary mark, "+ New Address" / "+ New Contact", Edit,
 * Disable / Enable (nothing is deleted). The primary contact is the form's Concern Person; a supplier's first office and
 * plant addresses its Office / Factory Address; a client's addresses its office and factories. A supplier's RFQs and POs
 * are emailed to its Purchase contacts.
 *   <AddressContactsSection kind="supplier" partyId={id} canEdit onChanged={reload} />
 */
export default function AddressContactsSection({ kind, partyId, canEdit = false, onChanged }) {
  const { showSuccess, showError } = useCustomToast();
  const [data, setData] = useState(null);
  const [addressForm, setAddressForm] = useState(null);
  const [contactForm, setContactForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const base = `/address-contacts/${kind}/${partyId}`;
  const load = useCallback(() => apiClient.get(base)
    .then((res) => setData(res.data || { addresses: [], contacts: [], addressTypes: [], purposes: [] }))
    .catch((err) => { setData({ addresses: [], contacts: [], addressTypes: [], purposes: [] }); showError("Address & Contacts not loaded", messageOf(err, "Could not read the addresses and contacts")); }), [base]);
  useEffect(() => { if (partyId) load(); }, [partyId, load]);
  const purposeWord = (p) => ((data?.purposes || []).find((x) => x.value === p)?.label || p).replace(/ \(.*\)$/, "");

  const send = async (action, title, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess(title, words);
      setAddressForm(null);
      setContactForm(null);
      await load();
      onChanged?.();
    } catch (err) {
      showError("Not saved", messageOf(err, "Could not save"));
    } finally {
      setSaving(false);
    }
  };
  const saveAddress = () => {
    const { _id, ...body } = addressForm;
    return send(() => (_id ? apiClient.put(`${base}/addresses/${_id}`, body) : apiClient.post(`${base}/addresses`, body)), "Address saved", `${body.addressTitle || body.addressLine1} is saved`);
  };
  const saveContact = () => {
    const { _id, ...body } = contactForm;
    const name = [body.firstName, body.lastName].filter(Boolean).join(" ");
    return send(() => (_id ? apiClient.put(`${base}/contacts/${_id}`, { ...body, addressId: body.addressId || null }) : apiClient.post(`${base}/contacts`, { ...body, addressId: body.addressId || null })), "Contact saved", `${name} is saved`);
  };
  const toggleAddress = (a) => send(() => apiClient.post(`${base}/addresses/${a._id}/status`, { status: a.status === 1 ? 0 : 1 }), a.status === 1 ? "Address disabled" : "Address enabled",
    `${a.addressTitle || a.addressLine1} is ${a.status === 1 ? "disabled" : "enabled again"}`);
  const toggleContact = (c) => send(() => apiClient.post(`${base}/contacts/${c._id}/status`, { status: c.status === 1 ? 0 : 1 }), c.status === 1 ? "Contact disabled" : "Contact enabled",
    `${c.fullName} is ${c.status === 1 ? "disabled" : "enabled again"}`);
  const setA = (k, v) => setAddressForm((f) => ({ ...f, [k]: v }));
  const setC = (k, v) => setContactForm((f) => ({ ...f, [k]: v }));
  const addressName = (id) => { const a = (data?.addresses || []).find((x) => x._id === id); return a ? (a.addressTitle || a.addressLine1) : null; };

  if (!data) return <Box w="100%" mt={3}><Spinner size="sm" /></Box>;
  return (
    <Box w="100%" border="1px solid" borderColor="gray.200" borderRadius="md" p={3} mt={3} data-testid={`${kind}-address-contacts`}>
      <Text fontSize="sm" fontWeight="600" mb={1}>Address & Contacts</Text>
      <Text fontSize="xs" color="gray.600" mb={3}>
        {kind === "supplier"
          ? "RFQs and POs are emailed to the active Purchase contacts (the first as To, the others copied); with none, to the primary contact, else the supplier's email. The primary contact is the Concern Person above."
          : "The primary contact is the Concern Person above; the client's Office and Plant addresses are its office and factory addresses."}
      </Text>
      <SimpleGrid columns={{ base: 1, md: 2 }} spacing={4}>
        <Box>
          <Flex justify="space-between" align="center" mb={2}>
            <Text fontSize="xs" fontWeight="700" color="gray.600" textTransform="uppercase">Addresses</Text>
            {canEdit && <CustomButton style={small} onClick={() => setAddressForm({ ...EMPTY_ADDRESS, addressType: kind === "client" ? "Plant" : "Billing" })}>+ New Address</CustomButton>}
          </Flex>
          {data.addresses.length === 0 ? <Text fontSize="xs" color="gray.500">No address yet.</Text> : (
            <SimpleGrid columns={1} spacing={2}>
              {data.addresses.map((a) => (
                <Card key={a._id} testId="address-card" title={a.addressTitle || a.addressType} canEdit={canEdit} busy={saving} disabled={a.status !== 1}
                  marks={[{ label: a.addressType, color: "gray" }, a.isPrimaryAddress && { label: "Primary", color: "blue" }, a.isShippingAddress && { label: "Shipping", color: "green" }, a.status !== 1 && { label: "Disabled", color: "red" }]}
                  lines={[a.display, a.gstin && `GSTIN: ${a.gstin}`, [a.phone, a.emailId].filter(Boolean).join(" · ")]}
                  onEdit={() => setAddressForm({ ...EMPTY_ADDRESS, ...Object.fromEntries(Object.keys(EMPTY_ADDRESS).map((k) => [k, a[k] ?? EMPTY_ADDRESS[k]])), _id: a._id, status: a.status })}
                  onToggle={() => toggleAddress(a)} />
              ))}
            </SimpleGrid>
          )}
        </Box>
        <Box>
          <Flex justify="space-between" align="center" mb={2}>
            <Text fontSize="xs" fontWeight="700" color="gray.600" textTransform="uppercase">Contacts</Text>
            {canEdit && <CustomButton style={small} onClick={() => setContactForm({ ...EMPTY_CONTACT, purposes: [kind === "supplier" ? "purchase" : "general"] })}>+ New Contact</CustomButton>}
          </Flex>
          {data.contacts.length === 0 ? <Text fontSize="xs" color="gray.500">No contact yet.</Text> : (
            <SimpleGrid columns={1} spacing={2}>
              {data.contacts.map((c) => (
                <Card key={c._id} testId="contact-card" title={c.fullName} canEdit={canEdit} busy={saving} disabled={c.status !== 1}
                  marks={[c.isPrimaryContact && { label: "Primary", color: "blue" }, ...(c.purposes || []).map((p) => ({ label: purposeWord(p), color: p === "purchase" ? "purple" : "gray" })), c.status !== 1 && { label: "Disabled", color: "red" }]}
                  lines={[c.designation, [c.mobileNo, c.phone].filter(Boolean).join(" · "), c.emailId, c.addressId && addressName(c.addressId) && `At: ${addressName(c.addressId)}`]}
                  onEdit={() => setContactForm({ ...EMPTY_CONTACT, ...Object.fromEntries(Object.keys(EMPTY_CONTACT).map((k) => [k, c[k] ?? EMPTY_CONTACT[k]])), _id: c._id, status: c.status })}
                  onToggle={() => toggleContact(c)} />
              ))}
            </SimpleGrid>
          )}
        </Box>
      </SimpleGrid>

      <Modal isOpen={!!addressForm} onClose={() => setAddressForm(null)} size="lg">
        <ModalOverlay />
        {addressForm && (
          <ModalContent>
            <ModalHeader fontSize="md">{addressForm._id ? "Edit Address" : "New Address"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={2} spacing={3}>
                <FormControl>
                  <CustomFormLabel>Address Title</CustomFormLabel>
                  <Input size="sm" aria-label="Address Title" value={addressForm.addressTitle} placeholder="Unit 2, Sanand" onChange={(e) => setA("addressTitle", e.target.value)} />
                </FormControl>
                <FormControl isRequired>
                  <CustomFormLabel>Address Type</CustomFormLabel>
                  <Select size="sm" aria-label="Address Type" value={addressForm.addressType} onChange={(e) => setA("addressType", e.target.value)}>
                    {(data.addressTypes || []).map((t) => <option key={t} value={t}>{t}</option>)}
                  </Select>
                </FormControl>
                <FormControl isRequired gridColumn="span 2">
                  <CustomFormLabel>Address Line 1</CustomFormLabel>
                  <Input size="sm" aria-label="Address Line 1" value={addressForm.addressLine1} onChange={(e) => setA("addressLine1", e.target.value)} />
                </FormControl>
                <FormControl gridColumn="span 2">
                  <CustomFormLabel>Address Line 2</CustomFormLabel>
                  <Input size="sm" aria-label="Address Line 2" value={addressForm.addressLine2} onChange={(e) => setA("addressLine2", e.target.value)} />
                </FormControl>
                {[["city", "City"], ["district", "District"], ["state", "State"], ["pincode", "PIN Code"], ["country", "Country"], ["gstin", "GSTIN"], ["phone", "Phone"], ["emailId", "Email Address"]].map(([k, label]) => (
                  <FormControl key={k}>
                    <CustomFormLabel>{label}</CustomFormLabel>
                    <Input size="sm" aria-label={label} value={addressForm[k]} onChange={(e) => setA(k, k === "gstin" ? e.target.value.toUpperCase() : e.target.value)} />
                  </FormControl>
                ))}
                <FormControl gridColumn="span 2">
                  <Checkbox size="sm" isChecked={addressForm.isPrimaryAddress} isDisabled={addressForm.status === 0} onChange={(e) => setA("isPrimaryAddress", e.target.checked)}>
                    <Text fontSize="xs">Preferred Billing Address (the {kind}'s primary address)</Text>
                  </Checkbox>
                  <Checkbox size="sm" mt={1} isChecked={addressForm.isShippingAddress} onChange={(e) => setA("isShippingAddress", e.target.checked)}>
                    <Text fontSize="xs">Preferred Shipping Address (goods are delivered here)</Text>
                  </Checkbox>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={saveAddress} isLoading={saving} style={main} isDisabled={!addressForm.addressLine1.trim()}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>

      <Modal isOpen={!!contactForm} onClose={() => setContactForm(null)} size="lg">
        <ModalOverlay />
        {contactForm && (
          <ModalContent>
            <ModalHeader fontSize="md">{contactForm._id ? "Edit Contact" : "New Contact"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={2} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>First Name</CustomFormLabel>
                  <Input size="sm" aria-label="First Name" value={contactForm.firstName} onChange={(e) => setC("firstName", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Last Name</CustomFormLabel>
                  <Input size="sm" aria-label="Last Name" value={contactForm.lastName} onChange={(e) => setC("lastName", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Designation</CustomFormLabel>
                  <Input size="sm" aria-label="Designation" value={contactForm.designation} placeholder="Purchase manager" onChange={(e) => setC("designation", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Email Address</CustomFormLabel>
                  <Input size="sm" aria-label="Email Address" type="email" value={contactForm.emailId} onChange={(e) => setC("emailId", e.target.value)} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Mobile No</CustomFormLabel>
                  <Input size="sm" aria-label="Mobile No" value={contactForm.mobileNo} onChange={(e) => setC("mobileNo", e.target.value.replace(/[^\d+\s-]/g, "").slice(0, 20))} />
                </FormControl>
                <FormControl>
                  <CustomFormLabel>Phone</CustomFormLabel>
                  <Input size="sm" aria-label="Phone" value={contactForm.phone} onChange={(e) => setC("phone", e.target.value.replace(/[^\d+\s-]/g, "").slice(0, 20))} />
                </FormControl>
                <FormControl gridColumn="span 2">
                  <CustomFormLabel>Address</CustomFormLabel>
                  <Select size="sm" aria-label="Contact's address" value={contactForm.addressId || ""} onChange={(e) => setC("addressId", e.target.value)}>
                    <option value="">None</option>
                    {data.addresses.filter((a) => a.status === 1 || a._id === contactForm.addressId).map((a) => <option key={a._id} value={a._id}>{a.addressTitle || a.addressLine1}</option>)}
                  </Select>
                </FormControl>
                <FormControl isRequired gridColumn="span 2">
                  <CustomFormLabel>For</CustomFormLabel>
                  <Wrap spacing={3}>
                    {(data.purposes || []).map((p) => (
                      <WrapItem key={p.value}>
                        <Checkbox size="sm" isChecked={contactForm.purposes.includes(p.value)}
                          onChange={() => setC("purposes", contactForm.purposes.includes(p.value) ? contactForm.purposes.filter((x) => x !== p.value) : [...contactForm.purposes, p.value])}>
                          <Text fontSize="xs">{p.label}</Text>
                        </Checkbox>
                      </WrapItem>
                    ))}
                  </Wrap>
                </FormControl>
                <FormControl gridColumn="span 2">
                  <Checkbox size="sm" isChecked={contactForm.isPrimaryContact} isDisabled={contactForm.status === 0} onChange={(e) => setC("isPrimaryContact", e.target.checked)}>
                    <Text fontSize="xs">Is Primary Contact (the form's Concern Person; takes over from the one now primary)</Text>
                  </Checkbox>
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={saveContact} isLoading={saving} style={main} isDisabled={!contactForm.firstName.trim() || !contactForm.purposes.length}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </Box>
  );
}
