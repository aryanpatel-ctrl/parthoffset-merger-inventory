import { useEffect, useRef, useState } from "react";
import { Input } from "@chakra-ui/react";

/**
 * A planned day. A date field reports a date at every key of the year (0002, 0020, 0202, 2026), so a typed day is saved when
 * the person leaves the field or presses Enter; a day picked from the calendar is saved at once. A half-typed year is
 * dropped, never sent.
 */
export default function DayInput({ value, onCommit, label, min, isDisabled }) {
  const [draft, setDraft] = useState(value ?? "");
  const typing = useRef(false);
  const saved = useRef(value);
  saved.current = value;
  useEffect(() => { setDraft(value ?? ""); }, [value]);

  // A day refused goes back to the saved one: the field never shows what was not kept
  const commit = async (day) => {
    typing.current = false;
    if (day === (value ?? "")) return;
    if (day && Number(day.slice(0, 4)) < 2000) { setDraft(value ?? ""); return; }
    await onCommit(day || null);
    setDraft(saved.current ?? "");
  };

  return (
    <Input
      size="xs" type="date" w="130px" aria-label={label} min={min} isDisabled={isDisabled} value={draft}
      onKeyDown={(e) => { if (e.key === "Enter") commit(e.target.value); else typing.current = true; }}
      onChange={(e) => { setDraft(e.target.value); if (!typing.current) commit(e.target.value); }}
      onBlur={(e) => { if (typing.current) commit(e.target.value); }}
    />
  );
}
