import React from "react";
import {
  Box,
  Stack,
  Step,
  StepDescription,
  StepIcon,
  StepIndicator,
  StepNumber,
  StepSeparator,
  StepStatus,
  StepTitle,
  Stepper,
} from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";

const CustomStepper = (allProps) => {
  const {
    steps,
    activeStep = 0,
    setActiveStep,
    direction = "column",
    children,
    index,
    ...props
  } = allProps;

  const { getStyles } = useTheme();
  const stepperStyles = getStyles(["stepper"]) || {};

  // Safely extract theme sub-styles
  const separatorStyles = stepperStyles.stepSeparator || {};
  const indicatorStyles = stepperStyles.stepIndicator || {};

  // Filter out specific theme sub-styles from the root spread
  const { stepSeparator, stepIndicator, ...rootStepperStyles } = stepperStyles;

  return (
    <Box>
      <Stepper
        index={activeStep}
        {...rootStepperStyles}
        {...props}
      >
        {steps.map((step, i) => (
          <Step
            key={i}
            alignItems="center"
            justifyContent="center"
            onClick={() => setActiveStep && setActiveStep(i)}
          >
            <Stack
              direction={direction}
              textAlign="center"
              alignItems="center"
              cursor={setActiveStep ? "pointer" : "default"}
            >
              <StepIndicator {...indicatorStyles}>
                <StepStatus
                  complete={<StepIcon />}
                  incomplete={<StepNumber />}
                  active={<StepNumber />}
                />
              </StepIndicator>

              <Box flexShrink="0">
                <StepTitle>{step.title}</StepTitle>
                {step.description && <StepDescription>{step.description}</StepDescription>}
              </Box>
            </Stack>

            <StepSeparator {...separatorStyles} />
          </Step>
        ))}
      </Stepper>

      <Box my={5}>{children}</Box>
    </Box>
  );
};

export default CustomStepper;
