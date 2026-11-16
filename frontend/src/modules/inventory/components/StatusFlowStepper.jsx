/**
 * StatusFlowStepper - Horizontal workflow stepper for inventory documents
 * Supports: MR, PO, RFQ, GRN, Material Issue, Stock Adjustment, Purchase Return, Debit Note
 *
 * Look unchanged (user decision 2026-10-16). Behaviour (clickable steps everywhere):
 * - Finished and current steps are buttons ("View <step>", aria-current="step" on the current one);
 *   clicking one shows what happened at that step. Steps not reached yet are not clickable ("Not reached yet").
 * - A cancelled document keeps the steps it reached (reachedStep) clickable.
 * - The viewed step (activeViewStep) is highlighted, with "← Viewing".
 * Status configs, step lists and the click rules live in ../utils/stepView.js (npm run test:steps).
 * Pages render it through <StepBar> (stepper + "Viewing" line + discard dialog), driven by hooks/useStepView.
 */
import React from "react";
import { Box, HStack, Circle, Text, Flex, Icon, Tooltip } from "@chakra-ui/react";
import { FiCheck } from "react-icons/fi";
import { getStepForStatus, displayStepsFor } from "../utils/stepView.js";
import { useErpLook } from "../../../shared/doc/docLook";
import { ERP } from "../../../shared/erp/erpTokens";

/**
 * StatusFlowStepper Component
 * @param {string} currentStatus - Current document status
 * @param {string} docType - Document type: "mr" | "po" | "rfq" | "grn" | "issue" | ...
 * @param {Array} steps - Custom steps array (optional, uses docType default)
 * @param {boolean} showFinalStep - Show final step (PO Created for MR, etc.)
 * @param {Object} linkedDoc - Linked document (PO for MR, GRN for PO, etc.)
 * @param {Function} onStepClick - Callback when a step is clicked (step, index) => void
 * @param {boolean} clickable - Whether steps are clickable (default: true if onStepClick provided)
 * @param {number} activeViewStep - The step being viewed (optional)
 * @param {number} currentStep - Override the step the document is at (default: from currentStatus)
 * @param {number} reachedStep - Cancelled document: last step reached before the cancel
 * @param {Function} isStepClickable - (stepNumber) => boolean; default: completed or current steps
 */
const StatusFlowStepper = ({
  currentStatus = "draft",
  docType = "mr",
  steps = null,
  showFinalStep = true,
  linkedDoc = null,
  onStepClick = null,
  clickable = null,
  activeViewStep = null,
  currentStep: currentStepProp = null,
  reachedStep = 0,
  isStepClickable: canClickStep = null,
}) => {
  const erp = useErpLook();
  const currentStep = currentStepProp ?? getStepForStatus(currentStatus, docType);
  const isCancelled = currentStatus === "cancelled";
  const isClickable = clickable ?? !!onStepClick;

  const displaySteps = steps || displayStepsFor(docType, currentStatus, { linkedDoc, showFinalStep });

  const getStepState = (step) => {
    if (isCancelled) return "cancelled";
    if (step.step < currentStep) return "completed";
    if (step.step === currentStep) return "active";
    return "pending";
  };

  // Check if a step is clickable (completed or current step only; a cancelled document: the steps it reached)
  const isStepClickable = (step) => {
    if (!isClickable || !onStepClick) return false;
    if (canClickStep) return canClickStep(step.step);
    if (isCancelled) return step.step <= (reachedStep || 0);
    const state = getStepState(step);
    // Allow clicking on completed or active steps only
    return state === "completed" || state === "active";
  };

  const getCircleStyles = (state, isError = false, isViewActive = false) => {
    // If this step is the active view step, highlight it differently
    if (isViewActive) {
      return {
        bg: "#2563eb", // blue for view active
        color: "white",
        borderColor: "#2563eb",
        boxShadow: "0 0 0 3px rgba(37, 99, 235, 0.3)",
      };
    }

    switch (state) {
      case "completed":
        return {
          bg: "#0d9488", // teal
          color: "white",
          borderColor: "#0d9488",
        };
      case "active":
        return {
          bg: isError ? "#ef4444" : "#1a2744", // navy or red
          color: "white",
          borderColor: isError ? "#ef4444" : "#1a2744",
        };
      case "cancelled":
        return {
          bg: "#fee2e2",
          color: "#991b1b",
          borderColor: "#ef4444",
        };
      default:
        return {
          bg: "#f0f4f8",
          color: "#8898aa",
          borderColor: "#d1dae8",
        };
    }
  };

  const getLabelColor = (state, isError = false, isViewActive = false) => {
    if (isViewActive) return "#2563eb";

    switch (state) {
      case "completed":
        return "#0d9488";
      case "active":
        return isError ? "#ef4444" : "#1a2744";
      case "cancelled":
        return "#991b1b";
      default:
        return "#8898aa";
    }
  };

  const getLineColor = (stepIndex) => {
    const nextStep = displaySteps[stepIndex + 1];
    if (!nextStep) return "#d1dae8";

    const nextState = getStepState(nextStep);
    if (nextState === "completed" || nextState === "active") {
      return "#0d9488";
    }
    return "#d1dae8";
  };

  const handleStepClick = (step, index) => {
    if (isStepClickable(step) && onStepClick) {
      onStepClick(step, index);
    }
  };

  return (
    <Box
      bg="white"
      border="1px solid"
      borderColor={erp ? ERP.border : "gray.200"}
      borderRadius={erp ? ERP.radiusMd : "lg"}
      px={4}
      py={erp ? 3 : 4}
      mb={erp ? 0 : 4}
      boxShadow={erp ? "none" : "sm"}
    >
      <Flex
        align="center"
        justify="space-between"
        flexWrap="wrap"
        gap={2}
      >
        {displaySteps.map((step, index) => {
          const state = getStepState(step);
          const isError = step.status === "rejected" && state === "active";
          const isViewActive = activeViewStep === step.step;
          const circleStyles = getCircleStyles(state, isError, isViewActive);
          const labelColor = getLabelColor(state, isError, isViewActive);
          const isLast = index === displaySteps.length - 1;
          const canClick = isStepClickable(step);
          const isCurrent = state === "active" && currentStep === step.step;

          const stepContent = (
            <HStack
              as={canClick ? "button" : "div"}
              type={canClick ? "button" : undefined}
              aria-label={canClick ? `View ${step.label}` : undefined}
              aria-current={isCurrent ? "step" : undefined}
              aria-disabled={!canClick ? true : undefined}
              spacing={2}
              flexShrink={0}
              cursor={canClick ? "pointer" : "default"}
              onClick={canClick ? () => handleStepClick(step, index) : undefined}
              opacity={state === "pending" && !canClick ? 0.5 : 1}
              _hover={canClick ? {
                transform: "translateY(-1px)",
                "& > div:first-of-type": {
                  boxShadow: "0 2px 8px rgba(0,0,0,0.15)",
                },
              } : undefined}
              _focusVisible={canClick ? { outline: "2px solid #2563eb", outlineOffset: "2px", borderRadius: "md" } : undefined}
              transition="all 0.2s"
            >
              <Circle
                size="28px"
                bg={circleStyles.bg}
                color={circleStyles.color}
                border="1px solid"
                borderColor={circleStyles.borderColor}
                fontSize="xs"
                fontWeight="800"
                boxShadow={circleStyles.boxShadow}
                transition="all 0.2s"
              >
                {state === "completed" ? (
                  <Icon as={FiCheck} boxSize="14px" />
                ) : (
                  step.step
                )}
              </Circle>
              <Text
                fontSize="xs"
                fontWeight="700"
                color={labelColor}
                whiteSpace="nowrap"
                transition="color 0.2s"
              >
                {step.label}
                {state === "active" && currentStep === step.step && !activeViewStep && (
                  <Text as="span" fontWeight="400" ml={1}>
                    ← Current
                  </Text>
                )}
                {isViewActive && (
                  <Text as="span" fontWeight="400" ml={1}>
                    ← Viewing
                  </Text>
                )}
              </Text>
            </HStack>
          );

          return (
            <React.Fragment key={step.step}>
              {canClick ? (
                <Tooltip
                  label={`Click to view ${step.label}`}
                  fontSize="xs"
                  hasArrow
                  placement="top"
                >
                  {stepContent}
                </Tooltip>
              ) : state === "pending" || state === "cancelled" ? (
                <Tooltip
                  label="Not reached yet"
                  fontSize="xs"
                  hasArrow
                  placement="top"
                >
                  {stepContent}
                </Tooltip>
              ) : (
                stepContent
              )}

              {!isLast && (
                <Box
                  flex="1"
                  height="2px"
                  bg={getLineColor(index)}
                  minW="20px"
                  borderRadius="1px"
                  mx={1}
                />
              )}
            </React.Fragment>
          );
        })}
      </Flex>
    </Box>
  );
};

export default StatusFlowStepper;
