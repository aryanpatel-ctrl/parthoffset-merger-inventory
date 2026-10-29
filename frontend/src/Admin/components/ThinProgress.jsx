import { memo } from "react";
import { Box } from "@chakra-ui/react";
import { keyframes } from "@emotion/react";

const slide = keyframes`
  0% { transform: translateX(-100%); }
  100% { transform: translateX(350%); }
`;

/**
 * A thin indeterminate bar: "working on it" without hiding what is on screen.
 * Used for page navigation (fixed at the top of the window) and list refreshes (top of the table).
 */
const ThinProgress = memo(function ThinProgress({ position = "absolute", height = "2px", label = "Loading", zIndex = 5 }) {
  return (
    <Box
      position={position}
      top={0}
      left={0}
      right={0}
      h={height}
      zIndex={zIndex}
      overflow="hidden"
      bg="rgba(39, 91, 155, 0.15)"
      role="progressbar"
      aria-label={label}
      data-print-hide="true"
      pointerEvents="none"
    >
      <Box h="100%" w="30%" bg="#275B9B" animation={`${slide} 1s ease-in-out infinite`} />
    </Box>
  );
});

export default ThinProgress;
