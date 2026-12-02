import { useState } from "react";
import { Flex, Input, Link, Text } from "@chakra-ui/react";
import { CustomButton, CustomSelect } from "../../../shared/components/forms";

const small = { height: "1.5rem", fontSize: "0.7rem" };

/**
 * A box choosing a master row by its name (ERPNext: a Link field with its "+ Create a new …"): the active rows, the one
 * the record already has kept though inactive since; "+ New" (only for who may add to the master) adds one in place
 * and chooses it. `onAdd(name)` saves it and resolves to its name (a toast tells a refusal: it rejects)
 */
export default function MasterPick({ label, value, options, onChange, isDisabled, canAdd, onAdd, placeholder }) {
  const [adding, setAdding] = useState(null);
  const [saving, setSaving] = useState(false);
  const names = options.map((o) => o.label);
  const shown = value && !names.some((n) => n.toLowerCase() === String(value).toLowerCase()) ? [...names, value] : names;
  const add = async () => {
    const name = (adding || "").trim();
    if (!name) return;
    setSaving(true);
    try {
      const made = await onAdd(name);
      onChange(made || name);
      setAdding(null);
    } catch {
      // The caller's toast said why
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <CustomSelect aria-label={label} placeholder={placeholder || `Select ${label}`} value={value || ""} isDisabled={isDisabled} isReadOnly={isDisabled}
        onChange={(e) => onChange(e.target.value)}>
        {shown.map((n) => <option key={n} value={n}>{n}</option>)}
      </CustomSelect>
      {canAdd && !isDisabled && (adding === null ? (
        <Link fontSize="xs" color="blue.600" onClick={() => setAdding("")} aria-label={`New ${label}`}>+ New {label}</Link>
      ) : (
        <Flex gap={2} mt={1} align="center">
          <Input size="xs" autoFocus aria-label={`New ${label} name`} value={adding} maxLength={60} placeholder={`${label} name`}
            onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } if (e.key === "Escape") setAdding(null); }} />
          <CustomButton style={small} onClick={add} isLoading={saving} isDisabled={!adding.trim()}>Add</CustomButton>
          <Text as="button" type="button" fontSize="xs" color="gray.600" onClick={() => setAdding(null)}>Cancel</Text>
        </Flex>
      ))}
    </>
  );
}
