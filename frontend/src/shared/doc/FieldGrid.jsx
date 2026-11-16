import { Box, FormControl, FormErrorMessage, FormLabel, Input, Select, SimpleGrid, Text, Textarea, VStack } from "@chakra-ui/react";
import { useErpLook } from "./docLook";
import { ERP } from "../erp/erpTokens";

const isEmpty = (v) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/**
 * Header fields of a document (UI standard §3.4 / §3.5), laid out in the author's columns the way Frappe column
 * breaks do: 1 column on phones, 2 from md, up to 3 from xl.
 *
 * Every field looks the same in every state, as in ERPNext: the label above (small, muted, a red " *" when required)
 * and one box below. Edit mode: the input (filled grey, brand-blue focus). Read mode and fields that cannot be
 * changed: the same grey box holding the value (a little muted while the rest of the form is being edited). An
 * empty read-only field is not rendered (P5); textarea / fullWidth fields take the whole row under the columns.
 *
 * @param {"read"|"edit"} mode
 * @param {Array<Array<Field>>} columns - Field: { name, label, value, display?, type?: "text"|"textarea"|"select"|"date"|"number"|"custom",
 *   required?, editable?, options?: [{value,label}], placeholder?, render?: () => node (custom input), min?, hidden?, fullWidth? }
 * @param {Object} errors - { [name]: message }
 * @param {Function} onChange - (name, value)
 * @param {string} emptyText - shown for an empty read-only field instead of leaving it out (e.g. "—" on a page that
 *   lists every field of its document); a field with hideEmpty is still left out when empty
 */
export default function FieldGrid({ mode = "read", columns = [], errors = {}, onChange, emptyText = null }) {
  const isEdit = mode === "edit";
  const erp = useErpLook();
  const isWide = (f) => f.type === "textarea" || f.fullWidth;

  const renderField = (f) => {
    if (!f || f.hidden) return null;
    const editing = isEdit && f.editable !== false;
    if (!editing) {
      const blank = isEmpty(f.display ?? f.value);
      if (blank && (emptyText === null || f.hideEmpty)) return null;
      const shown = blank ? emptyText : f.display ?? f.value;
      if (erp) {
        return (
          <Box key={f.name} data-field={f.name} minW={0}>
            <Text fontSize="14px" color={ERP.label} mb="6px" lineHeight="21px" letterSpacing="0.28px">{f.label}</Text>
            <Box bg={ERP.control} borderRadius={ERP.radius} minH="28px" px="8px" py="4px" fontSize="14px" lineHeight="20px" letterSpacing="0.28px"
              color={isEdit || blank ? ERP.light : ERP.text} fontWeight={isEdit || blank ? 420 : 500} overflowWrap="break-word" whiteSpace={f.type === "textarea" ? "pre-wrap" : undefined}>
              {shown}
            </Box>
          </Box>
        );
      }
      return (
        <Box key={f.name} data-field={f.name} minW={0}>
          <Text fontSize="xs" color="fg.muted" mb="6px" lineHeight="short">{f.label}</Text>
          <Box
            bg="bg.muted"
            borderRadius="md"
            minH="28px"
            px={2}
            py="5px"
            fontSize="sm"
            lineHeight="18px"
            color={isEdit || blank ? "fg.muted" : "fg.default"}
            overflowWrap="break-word"
            whiteSpace={f.type === "textarea" ? "pre-wrap" : undefined}
          >
            {shown}
          </Box>
        </Box>
      );
    }
    const error = errors?.[f.name];
    const set = (value) => onChange?.(f.name, value);
    let input;
    if (f.type === "custom" && f.render) input = f.render();
    else if (f.type === "select") {
      input = (
        <Select value={f.value ?? ""} onChange={(e) => set(e.target.value)} placeholder={f.placeholder}>
          {(f.options || []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      );
    } else if (f.type === "textarea") {
      input = <Textarea value={f.value ?? ""} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} rows={3} resize="vertical" />;
    } else if (f.type === "number") {
      input = <Input type="number" value={f.value ?? ""} min={f.min} onWheel={(e) => e.currentTarget.blur()} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} />;
    } else if (f.type === "date") {
      input = <Input type="date" value={f.value ?? ""} min={f.min} onChange={(e) => set(e.target.value)} />;
    } else {
      input = <Input value={f.value ?? ""} onChange={(e) => set(e.target.value)} placeholder={f.placeholder} />;
    }
    return (
      <FormControl key={f.name} isRequired={!!f.required} isInvalid={!!error} data-field={f.name}>
        <FormLabel>{f.label}</FormLabel>
        {input}
        {error && <FormErrorMessage>{error}</FormErrorMessage>}
      </FormControl>
    );
  };

  // The author's columns (like Frappe column breaks); wide fields go under them, across the whole row
  const authored = columns
    .map((col) => (col || []).filter((f) => f && !isWide(f)).map(renderField).filter(Boolean))
    .filter((col) => col.length > 0);
  // ERPNext's form has two columns: more than two of the author's are poured into two, in order (left first)
  const rendered = erp && authored.length > 2
    ? (() => { const all = authored.flat(); const half = Math.ceil(all.length / 2); return [all.slice(0, half), all.slice(half)]; })()
    : authored;
  const wide = columns.flat().filter((f) => f && isWide(f)).map(renderField).filter(Boolean);
  if (rendered.length === 0 && wide.length === 0) return null;

  return (
    <VStack align="stretch" spacing={4}>
      {rendered.length > 0 && (
        <SimpleGrid columns={erp ? { base: 1, md: Math.min(rendered.length, 2) } : { base: 1, md: Math.min(rendered.length, 2), xl: Math.min(rendered.length, 3) }} columnGap={erp ? "30px" : 6} rowGap={erp ? "16px" : 4}>
          {rendered.map((col, i) => (
            <VStack key={i} align="stretch" spacing={erp ? "16px" : 4}>{col}</VStack>
          ))}
        </SimpleGrid>
      )}
      {wide}
    </VStack>
  );
}
