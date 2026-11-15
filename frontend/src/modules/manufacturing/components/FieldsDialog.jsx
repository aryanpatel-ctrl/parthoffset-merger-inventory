import { useEffect, useState } from "react";
import {
  Box, Button, Checkbox, FormControl, FormLabel, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, Text, Textarea,
} from "@chakra-ui/react";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };

/**
 * A small form in a dialog (manufacturing F11's actions: a corrective card, a rework, a reprint, a rework receipt):
 * `fields` [{ key, label, type: number | text | textarea | select | checkbox, options: [[value, label]], required, min, hint }],
 * `initial` values, `check(values)` → what is still missing (none: it may be saved)
 */
export default function FieldsDialog({ isOpen, onClose, title, prompt, fields, initial = {}, check, onSave, saveLabel = "Save", busy, testId }) {
  const [v, setV] = useState(initial);
  useEffect(() => { if (isOpen) setV(initial); }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const missing = fields.find((f) => f.required && (v[f.key] === undefined || v[f.key] === null || String(v[f.key]).trim() === ""))?.label;
  const problem = missing ? `${missing} is needed` : check?.(v) || "";
  const set = (k, value) => setV((x) => ({ ...x, [k]: value }));
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="lg">
      <ModalOverlay />
      <ModalContent data-testid={testId}>
        <ModalHeader fontSize="lg">{title}</ModalHeader>
        <ModalCloseButton />
        <ModalBody>
          {prompt && <Box px={4} py={2.5} mb={4} borderRadius="md" bg="notice.blue.bg" color="notice.blue.fg" fontSize="sm">{prompt}</Box>}
          <Box display="grid" gap={4}>
            {fields.map((f) => (
              <FormControl key={f.key} isRequired={!!f.required}>
                {f.type === "checkbox" ? (
                  <Checkbox isChecked={!!v[f.key]} onChange={(e) => set(f.key, e.target.checked)} aria-label={f.label}>{f.label}</Checkbox>
                ) : (
                  <>
                    <FormLabel {...label}>{f.label}</FormLabel>
                    {f.type === "select" ? (
                      <Select {...field} placeholder={f.placeholder ?? "Choose"} value={v[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label}>
                        {(f.options ?? []).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                      </Select>
                    ) : f.type === "textarea" ? (
                      <Textarea size="sm" rows={2} bg="bg.subtle" value={v[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} placeholder={f.placeholder} maxLength={500} />
                    ) : (
                      <Input {...field} type={["number", "date"].includes(f.type) ? f.type : "text"} min={f.min} value={v[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} placeholder={f.placeholder} />
                    )}
                  </>
                )}
                {f.hint && <Text fontSize="xs" color="fg.subtle" mt={1}>{f.hint}</Text>}
              </FormControl>
            ))}
            {problem && <Text fontSize="xs" color="fg.subtle" data-testid={testId ? `${testId}-missing` : undefined}>{problem}</Text>}
          </Box>
        </ModalBody>
        <ModalFooter gap={2}>
          <Button size="sm" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" onClick={() => onSave(v)} isLoading={busy} isDisabled={!!problem}>{saveLabel}</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
