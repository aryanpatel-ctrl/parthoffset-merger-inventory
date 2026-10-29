import { ButtonGroup, Divider, Flex } from "@chakra-ui/react";
import React from "react";
import { useTheme } from "../context/ThemeContext";

export default function ButtonsLayout({ children }) {
  const { getStyles } = useTheme();

  return (
    <>
      <Divider my={2} />

      <Flex
        // position="sticky"
        w="100%"
        left={0}
        bottom={0}
        // bgColor={getStyles(["bg2"])}
        borderRadius="10px"
        zIndex={2}
        py={0}
        px={0}
        justifyContent="flex-start" // <-- Align buttons to left
      >
        <ButtonGroup gap={1}>{children}</ButtonGroup>
      </Flex>
    </>
  );
}
