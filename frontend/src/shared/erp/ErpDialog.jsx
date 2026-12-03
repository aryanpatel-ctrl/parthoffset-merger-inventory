import { useEffect, useRef, useState } from "react";
import { Box, Button, Flex, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Text } from "@chakra-ui/react";
import NoticeLine from "../doc/NoticeLine";
import { useConfirm } from "../doc/useConfirm";

/**
 * The one dialog with a form (backend/docs/erp-ui-analytics-plan.md section 4b; Frappe: a Dialog with its fields and
 * its primary action):
 *   - a prompt line on top (what the action does), the fields, then Cancel and the one primary action;
 *   - with edits (`dirty`), a click outside or Esc does nothing and Cancel / × asks "Discard changes?";
 *   - Save is not greyed out: clicked with problems (`problems`: what is still wrong, in words), the dialog says how
 *     many and which, the fields mark themselves (`tried` passed to the children), and the first marked field is
 *     focused; without problems it saves. A refusal from the server is the page's (a toast, or `refusal` shown here).
 *
 *   <ErpDialog isOpen title="Record bill" prompt="…" dirty={changed} problems={problemsOf(v)} onSave={save} busy={busy}>
 *     {(tried) => <Field isInvalid={tried && !v.billNo} … />}
 *   </ErpDialog>
 */
export default function ErpDialog({
  isOpen, onClose, title, prompt, children, onSave, saveLabel = "Save", cancelLabel = "Cancel", busy = false,
  dirty: asked = false, problems = [], refusal = "", size = "lg", testId, saveDisabled = false, footerLeft = null, scroll = false, danger = false,
  showSave = true, headerRight = null,
}) {
  const [tried, setTried] = useState(false);
  // Anything typed, ticked or picked in the dialog counts as an edit, besides what the caller says
  const [touched, setTouched] = useState(false);
  const dirty = asked || touched;
  const [confirm, confirmDialog] = useConfirm();
  const bodyRef = useRef(null);
  useEffect(() => { if (isOpen) { setTried(false); setTouched(false); } }, [isOpen]);
  const list = (problems || []).filter(Boolean);

  const close = async () => {
    if (busy) return;
    if (dirty && !(await confirm({ title: "Discard changes?", text: "What you typed in this dialog is not saved.", action: "Discard" }))) return;
    onClose();
  };
  const save = () => {
    setTried(true);
    if (list.length) {
      // The first field that marked itself wrong gets the focus (Frappe scrolls to the first missing field)
      setTimeout(() => bodyRef.current?.querySelector('[aria-invalid="true"]')?.focus(), 0);
      return;
    }
    onSave?.();
  };

  return (
    <>
      <Modal isOpen={isOpen} onClose={close} size={size} closeOnOverlayClick={!dirty} closeOnEsc={!dirty} scrollBehavior={scroll ? "inside" : "outside"}>
        <ModalOverlay />
        <ModalContent data-testid={testId}>
          {/* headerRight: a small field or figure on the header's right, beside the title (as the Complete form's date) */}
          <ModalHeader fontSize="lg" pr={12} display={headerRight ? "flex" : undefined} alignItems="center" gap={3}>
            {headerRight ? <><Box flex="1" minW={0}>{title}</Box><Box flexShrink={0} fontSize="sm" fontWeight="normal">{headerRight}</Box></> : title}
          </ModalHeader>
          <ModalCloseButton isDisabled={busy} />
          <ModalBody ref={bodyRef} onChangeCapture={() => setTouched(true)}>
            {prompt && <Box mb={4}><NoticeLine color="blue">{prompt}</NoticeLine></Box>}
            {typeof children === "function" ? children(tried) : children}
          </ModalBody>
          <ModalFooter gap={3} alignItems="center">
            <Box flex="1" minW={0}>
              {tried && list.length > 0 ? (
                <Text fontSize="xs" color="indicator.red.fg" role="alert" data-testid={testId ? `${testId}-problems` : "dialog-problems"}>
                  {list.length === 1 ? list[0] : `${list.length} things to fix: ${list.join("; ")}`}
                </Text>
              ) : refusal ? (
                <Text fontSize="xs" color="indicator.red.fg" role="alert">{refusal}</Text>
              ) : footerLeft}
            </Box>
            <Flex gap={2}>
              <Button size="sm" variant="secondary" onClick={close} isDisabled={busy}>{cancelLabel}</Button>
              {showSave && <Button size="sm" variant={danger ? "danger" : "primary"} onClick={save} isLoading={busy} isDisabled={saveDisabled}>{saveLabel}</Button>}
            </Flex>
          </ModalFooter>
        </ModalContent>
      </Modal>
      {confirmDialog}
    </>
  );
}
