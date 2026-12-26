import React from "react";
import { Box, Text } from "@chakra-ui/react";

/**
 * What a dropdown's list says when it has nothing to choose (no options at all, or none for what was typed): centred, small
 * and grey, the same in every dropdown (the plain, multi, combobox and search ones). The standard words are "No results found";
 * a list with a better answer passes its own (for example "No pending Job Sheets available").
 */
const DropdownEmpty = ({ children = "No results found" }) => (
  <Box p={2.5} w="100%" textAlign="center">
    <Text fontSize="12px" color="gray.500">{children}</Text>
  </Box>
);

export default DropdownEmpty;
