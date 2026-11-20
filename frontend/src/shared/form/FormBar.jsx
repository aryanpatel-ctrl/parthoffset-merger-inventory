/**
 * A form's Save bar (owner 2026-11-10: forms behave as an ERP form, as Fiori's footer toolbar and D365's action pane):
 *   sticky at the bottom of the form, Cancel then the one primary Save at the right, in the brand style;
 *   on the left, what is going on: "Unsaved changes", or after a Save that was refused, how many problems and which,
 *   with the first one's field focused (click the line to go there again);
 *   mod+S saves while there are edits; leaving with edits asks "Discard changes?", except the save's own navigation.
 *
 *   <FormBar dirty={isDirty} saving={loading} errors={errors} onSave={handleSubmit}
 *            onCancel={() => navigate(back)} saveLabel="Save" saveDisabled={id ? !isDirty : false} />
 *   readOnly: one Close button (onClose), no guard.
 *
 * Edits are the user's: until something is typed, ticked or picked in the form (a menu's option too, wherever it opens),
 * `dirty` alone asks nothing. The old forms fill in their own values after they open (defaults on a new one, details
 * read in on a saved one), which their dirty checks count as changes, and leaving an untouched form must not ask.
 */
import { useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Text } from "@chakra-ui/react";
import { useLeaveGuard, useSaveKey } from "../doc/useLeaveGuard";
import { errorMessages, focusFirstError } from "./firstError";

export default function FormBar({
  dirty = false,
  saving = false,
  errors,
  onSave,
  onCancel,
  saveLabel = "Save",
  cancelLabel = "Cancel",
  saveDisabled = false,
  readOnly = false,
  onClose,
  closeLabel = "Close",
  children,
}) {
  const barRef = useRef(null);
  const savingRef = useRef(saving);
  savingRef.current = saving;
  // A Save was asked and its outcome is not yet seen: its errors, when they come, get the focus
  const [asked, setAsked] = useState(0);
  const handled = useRef(0);
  const messages = errorMessages(errors);
  const rootOf = () => barRef.current?.closest("[data-form-root]") || document;

  const save = () => {
    if (saving || saveDisabled) return;
    setAsked((n) => n + 1);
    onSave?.();
  };

  useEffect(() => {
    if (!asked || handled.current === asked || !messages.length) return;
    handled.current = asked;
    // After the fields have drawn their red state
    requestAnimationFrame(() => focusFirstError(rootOf()));
  }, [asked, messages.length]);

  // The user's first edit: typed, ticked or picked in the form, or an option picked in a menu it opened
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (touched || readOnly) return undefined;
    const root = rootOf();
    const mark = (e) => { if (e.isTrusted) setTouched(true); };
    const picked = (e) => {
      if (e.isTrusted && e.target?.closest?.("[role=option], [role=menuitemradio], [role=menuitemcheckbox], [class*='-option']")) setTouched(true);
    };
    root.addEventListener("input", mark, true);
    root.addEventListener("change", mark, true);
    document.addEventListener("click", picked, true);
    return () => {
      root.removeEventListener("input", mark, true);
      root.removeEventListener("change", mark, true);
      document.removeEventListener("click", picked, true);
    };
  }, [touched, readOnly]);
  const edited = touched && dirty;
  const guarded = edited && !readOnly;
  // The save's own "go to the document" passes while it is saving
  const leaveDialog = useLeaveGuard(guarded, { passing: () => savingRef.current });
  useSaveKey(save, { when: () => guarded && !savingRef.current && !saveDisabled });

  const shown = asked > 0 && messages.length > 0;
  return (
    <Box
      ref={barRef}
      position="sticky"
      bottom={-4} // FormLayout keeps pb={4} under its content: -4 lets the bar sit flush at the bottom edge, so scrolled rows do not show under it
      zIndex={3}
      mt={3}
      mx={-3}
      px={3}
      py={2}
      bg="bg.page"
      borderTop="1px solid"
      borderColor="border.default"
      boxShadow="0 -2px 6px rgba(15, 23, 42, 0.06)"
      data-testid="form-bar"
    >
      <Flex align="center" gap={3} wrap="wrap">
        <Box flex="1" minW={0} role={shown ? "alert" : undefined}>
          {readOnly ? null : shown ? (
            <Text
              as="button"
              type="button"
              textAlign="left"
              fontSize="sm"
              color="red.600"
              noOfLines={2}
              onClick={() => focusFirstError(rootOf())}
              title="Go to the first one"
            >
              <Text as="span" fontWeight="semibold">{messages.length === 1 ? "1 problem" : `${messages.length} problems`} to fix: </Text>
              {messages.join(" · ")}
            </Text>
          ) : edited ? (
            <Text fontSize="sm" color="fg.subtle">Unsaved changes</Text>
          ) : null}
        </Box>
        {children}
        {readOnly ? (
          <Button size="sm" variant="secondary" onClick={onClose || onCancel}>{closeLabel}</Button>
        ) : (
          <>
            {onCancel && <Button size="sm" variant="secondary" onClick={onCancel} isDisabled={saving}>{cancelLabel}</Button>}
            <Button size="sm" variant="primary" onClick={save} isLoading={saving} isDisabled={saveDisabled}>{saveLabel}</Button>
          </>
        )}
      </Flex>
      {leaveDialog}
    </Box>
  );
}
