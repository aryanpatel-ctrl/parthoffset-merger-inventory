import { useEffect, useState } from "react";
import { Box, Checkbox, FormControl, FormErrorMessage, FormLabel, Input, Select, Text, Textarea } from "@chakra-ui/react";
import ErpDialog from "../../../shared/erp/ErpDialog";

const field = { size: "sm", bg: "bg.subtle", border: "1px solid", borderColor: "border.default" };
const label = { fontSize: "xs", color: "fg.subtle", mb: 1 };
const blank = (x) => x === undefined || x === null || String(x).trim() === "";

/** What is wrong with one field's value, in words ("" when nothing) */
const fieldProblem = (f, value) => {
  if (blank(value)) return f.required ? `${f.label} is needed` : "";
  if (f.type !== "number") return "";
  const n = Number(value);
  if (!Number.isFinite(n)) return `${f.label} is a number`;
  if (f.whole && !Number.isInteger(n)) return `${f.label} is a whole number`;
  if (f.min !== undefined && n < f.min) return `${f.label} is at least ${f.min}`;
  if (f.max !== undefined && n > f.max) return `${f.label} is at most ${f.max}`;
  return "";
};

/**
 * A small form in a dialog (a corrective card, a rework, a reprint, a bill, a booking…) on the one dialog (ErpDialog):
 * `fields` [{ key, label, type: number | text | textarea | select | checkbox | date | datetime-local, options: [[value,
 * label]], required, min, max, whole, hint, placeholder }], `initial` values, `check(values)` → what else is wrong (a
 * sentence, "" when nothing). Save lists every problem and marks each field; edits ask before the dialog closes
 */
export default function FieldsDialog({ isOpen, onClose, title, prompt, fields, initial = {}, check, onSave, saveLabel = "Save", busy, testId }) {
  const [v, setV] = useState(initial);
  useEffect(() => { if (isOpen) setV(initial); }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k, value) => setV((x) => ({ ...x, [k]: value }));
  const own = Object.fromEntries(fields.map((f) => [f.key, fieldProblem(f, v[f.key])]));
  const more = check?.(v) || "";
  const problems = [...Object.values(own).filter(Boolean), ...(more && !Object.values(own).some(Boolean) ? [more] : [])];
  const dirty = fields.some((f) => String(v[f.key] ?? "") !== String(initial[f.key] ?? ""));

  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title={title} prompt={prompt} testId={testId} busy={busy} saveLabel={saveLabel}
      dirty={dirty} problems={problems} onSave={() => onSave(v)}>
      {(tried) => (
        <Box display="grid" gap={4}>
          {fields.map((f) => {
            const wrong = tried && !!own[f.key];
            return (
              <FormControl key={f.key} isRequired={!!f.required} isInvalid={wrong}>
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
                      <Input {...field} type={["number", "date", "datetime-local"].includes(f.type) ? f.type : "text"} min={f.min} max={f.max} step={f.type === "number" ? (f.whole ? 1 : "any") : undefined}
                        value={v[f.key] ?? ""} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} placeholder={f.placeholder} />
                    )}
                  </>
                )}
                {wrong ? <FormErrorMessage fontSize="xs">{own[f.key]}</FormErrorMessage> : f.hint && <Text fontSize="xs" color="fg.subtle" mt={1}>{f.hint}</Text>}
              </FormControl>
            );
          })}
          {more && <Text fontSize="xs" color={tried ? "indicator.red.fg" : "fg.subtle"} data-testid={testId ? `${testId}-missing` : undefined}>{more}</Text>}
        </Box>
      )}
    </ErpDialog>
  );
}
