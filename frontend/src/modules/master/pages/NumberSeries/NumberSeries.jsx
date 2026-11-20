import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, Code, FormControl, HStack, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, SimpleGrid, Text,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const serverUrl = import.meta.env.VITE_SERVER_URL;
const PATH = "/inventory/number-series";
const main = { height: "1.5rem", fontSize: "0.75rem" };
const RESETS = { never: "Never", year: "Each calendar year", financial_year: "Each financial year" };
/** The parts a pattern takes, in words */
const PARTS = [
  ["{FY}", "the financial year, 2026-27 (starts again each financial year)"],
  ["{YYYY}", "the year, 2026 (starts again each January)"],
  ["{YY}", "the year, 26"],
  ["{####}", "the running number, 0001 (as many # as digits)"],
  ["{#}", "the running number, 1"],
];

/**
 * Number Series (Settings, owner 2026-11-17; SAP: number ranges; ERPNext: Naming Series): each document's number
 * pattern, when its running number starts again, the last number given and the next one. Edit sets the factory's own
 * pattern for every company (the next number shown as it is typed); Use default goes back. The numbers already given
 * stay; a number a document already has is skipped
 */
export default function NumberSeries() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("inventorySettings_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [next, setNext] = useState({ value: "", error: "" });
  const [saving, setSaving] = useState(false);

  // The next number as the pattern is typed (nothing saved)
  useEffect(() => {
    if (!form) return undefined;
    const pattern = form.pattern.trim();
    const timer = setTimeout(() => {
      apiClient.get(`${PATH}/${form.docType}/preview?pattern=${encodeURIComponent(pattern)}`).then((res) => setNext({ value: res.data.next, error: "" }))
        .catch((err) => setNext({ value: "", error: err.message || "Not a pattern" }));
    }, 300);
    return () => clearTimeout(timer);
  }, [form]);

  const send = async (action, words) => {
    setSaving(true);
    try {
      const res = await action();
      showSuccess("Saved", words(res));
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.message || "Could not save the number series");
    } finally {
      setSaving(false);
    }
  };
  const save = () => send(() => apiClient.put(`${PATH}/${form.docType}`, { pattern: form.pattern.trim(), reason: form.reason }), (res) => `${form.label}: the next number is ${res.data.next}`);
  const useDefault = () => send(() => apiClient.delete(`${PATH}/${form.docType}`), (res) => `${form.label}: back to ${res.data.pattern}, the next number is ${res.data.next}`);

  return (
    <>
      <Helmet><title>Number Series | Parthoffset</title></Helmet>
      <ListingLayout
        url={`${serverUrl}${PATH}`}
        jobSheetStyle
        searchFields={["label", "pattern"]}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Document", value: "label", sortValue: null, render: (r) => <Text as="span" fontWeight="semibold" data-testid={`series-${r.docType}`}>{r.label}</Text> },
          { name: "Pattern", value: "pattern", sortValue: null, render: (r) => <Code fontSize="xs">{r.pattern}</Code> },
          { name: "Set by", value: "own", sortValue: null, render: (r) => (r.own ? "You" : "Default") },
          { name: "Starts again", value: "resets", sortValue: null, render: (r) => RESETS[r.resets] ?? r.resets },
          { name: "Numbered", value: "numberedWhen", sortValue: null, render: (r) => r.numberedWhen },
          { name: "Last number", value: "last", sortValue: null, render: (r) => r.last || "-" },
          { name: "Next number", value: "next", sortValue: null, render: (r) => <Text as="span" fontWeight="semibold">{r.next || "-"}</Text> },
        ]}
        createPermission={false}
        updatePermission={mayChange}
        onEditClick={(r) => { setNext({ value: r.next, error: "" }); setForm({ docType: r.docType, label: r.label, pattern: r.pattern, defaultPattern: r.defaultPattern, own: r.own, was: r.pattern, reason: "" }); }}
        deletePermission={false}
        viewPermission
        moduleName="numberSeries"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="lg">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.label} numbers</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <Text fontSize="sm" color="gray.600">New documents take the pattern; the numbers already given stay as they are. The default is <Code fontSize="xs">{form.defaultPattern}</Code>.</Text>
                <FormControl>
                  <CustomFormLabel>Pattern</CustomFormLabel>
                  <Input size="sm" aria-label="Pattern" fontFamily="mono" value={form.pattern} onChange={(e) => setForm((f) => ({ ...f, pattern: e.target.value }))} />
                </FormControl>
                <Box p={2} bg="gray.50" borderRadius="md" data-testid="series-next">
                  {next.error
                    ? <Text fontSize="sm" color="red.600">{next.error}</Text>
                    : <Text fontSize="sm">The next {form.label} will be <b>{next.value}</b></Text>}
                </Box>
                <Box>
                  {PARTS.map(([part, words]) => (
                    <HStack key={part} spacing={2} fontSize="xs" color="gray.600"><Code fontSize="xs" minW="4.5rem">{part}</Code><Text>{words}</Text></HStack>
                  ))}
                </Box>
                <FormControl>
                  <CustomFormLabel>Why (kept with the change)</CustomFormLabel>
                  <Input size="sm" aria-label="Why" placeholder="e.g. numbers by financial year" value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} />
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter gap={2}>
              {form.own && <CustomButton designType={3} onClick={useDefault} isLoading={saving} style={main}>Use default</CustomButton>}
              <CustomButton onClick={save} isLoading={saving} isDisabled={!!next.error || form.pattern.trim() === form.was} style={main}>Save</CustomButton>
            </ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
