import { useRef } from "react";
import {
  AlertDialog, AlertDialogBody, AlertDialogContent, AlertDialogFooter, AlertDialogHeader, AlertDialogOverlay,
  Box, Button, Link, Text,
} from "@chakra-ui/react";
import StatusFlowStepper from "./StatusFlowStepper";
import { displayStepsFor, stepMetaOf } from "../utils/stepView.js";
import { formatDate } from "../../../shared/doc/format.js";

/**
 * "Viewing: Submitted · 14 Oct 2026 by Aryan   ← Back to current step" (shown only while a past step is open)
 */
export function StepViewingLine({ label, at, by, onBack }) {
  const when = formatDate(at);
  return (
    <Box
      role="status"
      display="flex"
      flexWrap="wrap"
      alignItems="baseline"
      columnGap={4}
      rowGap={1}
      mt={-1}
      mb={3}
      fontSize="xs"
      color="fg.subtle"
    >
      <Text as="span">
        Viewing: <Text as="span" color="fg.default">{label}</Text>
        {when && <> · {when}</>}
        {by && <> by {by}</>}
      </Text>
      <Link as="button" type="button" onClick={onBack} color="brand.500" fontSize="xs" _hover={{ textDecoration: "underline" }}>
        ← Back to current step
      </Link>
    </Box>
  );
}

/** "Discard changes?" before an edited form shows an earlier step ("Keep editing" has the focus) */
export function DiscardStepDialog({ isOpen, stepLabel, onKeep, onDiscard }) {
  const keepRef = useRef(null);
  return (
    <AlertDialog isOpen={isOpen} leastDestructiveRef={keepRef} onClose={onKeep} isCentered size="sm">
      <AlertDialogOverlay>
        <AlertDialogContent>
          <AlertDialogHeader fontSize="md" fontWeight="medium" pb={2}>Discard changes?</AlertDialogHeader>
          <AlertDialogBody fontSize="sm" color="fg.muted">
            You have unsaved changes. Discard them and view {stepLabel || "this step"}?
          </AlertDialogBody>
          <AlertDialogFooter gap={2}>
            <Button ref={keepRef} size="sm" variant="secondary" onClick={onKeep}>Keep editing</Button>
            <Button size="sm" variant="danger" onClick={onDiscard}>Discard</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialogOverlay>
    </AlertDialog>
  );
}

/**
 * Step bar of an inventory document: the clickable StatusFlowStepper, the "Viewing" line while a past step is
 * open, and the discard dialog. Driven by hooks/useStepView.
 *
 *   const stepView = useStepView({ currentStep, maxStep, ... });
 *   <StepBar stepView={stepView} docType="grn" currentStatus={grn.grnStatus} doc={grn} />
 *
 * @param {Object} stepView - useStepView() result
 * @param {string} docType
 * @param {string} currentStatus
 * @param {Array} [steps] - custom steps (default: displayStepsFor(docType, currentStatus))
 * @param {Object} [doc] - the document (who / when of the viewed step)
 * @param {Function} [metaOf] - (step) => { at, by } when the doctype's default does not fit
 * @param {boolean} [showViewingLine] - false: no "Viewing: … ← Back to current step" line (the MR / Review pages;
 *   clicking the current step goes back)
 */
export default function StepBar({ stepView, docType, currentStatus, steps, doc, metaOf, showViewingLine = true }) {
  const shownSteps = steps || displayStepsFor(docType, currentStatus);
  const labelOf = (n) => shownSteps.find((s) => s.step === n)?.label || `step ${n}`;
  const viewed = stepView.viewStep;
  const meta = viewed ? (metaOf ? metaOf(viewed) : stepMetaOf(docType, doc, viewed)) : null;

  return (
    <>
      <StatusFlowStepper
        currentStatus={currentStatus}
        docType={docType}
        steps={shownSteps}
        currentStep={stepView.currentStep}
        reachedStep={stepView.reachedStep}
        onStepClick={stepView.onStepClick}
        isStepClickable={stepView.isClickable}
        activeViewStep={viewed}
      />
      {viewed && showViewingLine && <StepViewingLine label={labelOf(viewed)} at={meta?.at} by={meta?.by} onBack={stepView.backToCurrent} />}
      <DiscardStepDialog
        isOpen={stepView.pendingStep !== null}
        stepLabel={stepView.pendingStep !== null ? labelOf(stepView.pendingStep) : ""}
        onKeep={stepView.cancelDiscard}
        onDiscard={stepView.confirmDiscard}
      />
    </>
  );
}
