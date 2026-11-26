/**
 * The Job Card's Paper Cut (shared by the Job Card form and Production Planning, owner 2026-11-23: the Job Card page
 * merged into Production Planning): the cut's value and its picture; the picture also gives the printing sheet's size.
 */
import { Box, Flex, FormControl, Grid, Input, Text, VStack } from "@chakra-ui/react";

/**
 * The printing sheet a cut gives (owner 2026-11-11: Sheet Size is the Paper Size divided as the cut's picture shows it):
 * its columns divide the paper's first size (L), its rows the second (B). The L-shape gives pieces of two sizes: no one
 * Sheet Size. Rounded to 2 decimals (23 ÷ 3 = 7.67).
 */
const CUT_GRID = { "1x1": [1, 1], "1/2": [2, 1], "1x3": [3, 1], "2x2": [2, 2], "3rows": [1, 3], "2x3": [3, 2], "2x4": [4, 2], lshape: null };
export const sheetOfCut = (paper, patternId) => {
  const grid = CUT_GRID[patternId];
  const l = Number(paper?.length);
  const b = Number(paper?.width);
  if (!grid || !(l > 0) || !(b > 0)) return null;
  const round = (n) => String(Math.round(n * 100) / 100);
  return { length: round(l / grid[0]), width: round(b / grid[1]) };
};

const PaperCutSelector = ({ value, patternId, onChange, isReadOnly, error }) => {
  const patterns = [
    {
      id: "1x1", cutValue: 1, label: "1/1 (No cut)",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} /></Flex>
    },
    {
      id: "1/2", cutValue: 2, label: "1/2 (1 cut)",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "1x3", cutValue: 3, label: "1/3 (2 cuts)", subLabel: "Vertical",
      render: () => <Flex h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} borderRight="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "2x2", cutValue: 4, label: "1/4 (3 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
    {
      id: "lshape", cutValue: 3, label: "1/3 (3 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box gridRow="span 2" /><Box borderRight="1px solid" borderColor="inherit" /></Grid>
    },
    {
      id: "3rows", cutValue: 3, label: "1/3 (3 cuts)", subLabel: "Horizontal",
      render: () => <Flex direction="column" h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" overflow="hidden"><Box flex={1} borderBottom="1px solid" borderColor="inherit" /><Box flex={1} borderBottom="1px solid" borderColor="inherit" /><Box flex={1} /></Flex>
    },
    {
      id: "2x3", cutValue: 6, label: "1/6 (5 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="1fr 1fr 1fr" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
    {
      id: "2x4", cutValue: 8, label: "1/8 (7 cuts)",
      render: () => <Grid h="100%" w="100%" border="1px solid" borderColor="inherit" borderRadius="sm" templateColumns="repeat(4, 1fr)" templateRows="1fr 1fr"><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderBottom="1px solid" borderColor="inherit" /><Box borderBottom="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box borderRight="1px solid" borderColor="inherit" /><Box /></Grid>
    },
  ];

  return (
    <FormControl isInvalid={!!error} mb={4}>
      <Box w="100%" border="1px solid" borderColor={error ? "red.500" : "#E2E8F0"} borderRadius="md" bg="white" overflow="hidden">
        <Box px={4} py={3} bg="gray.50" borderBottom="1px solid #E2E8F0">
          <Text fontSize="sm" fontWeight="bold" color="gray.500" textTransform="uppercase">
            Paper Cut <Box as="span" color="red.500" ml={1}>*</Box>
          </Text>
        </Box>
        <Flex p={4} gap={8} align="center" wrap={{ base: "wrap", md: "nowrap" }}>
          <VStack align="flex-start" spacing={0} w="100px" flexShrink={0}>
            <Text fontSize="xs" fontWeight="bold" color="gray.400" textTransform="uppercase">Cut Value</Text>
            <Input
              type="number"
              value={value !== undefined && value !== null && value !== "" ? String(value) : ""}
              onChange={(e) => {
                const val = e.target.value.replace(/[^0-9]/g, "");
                if (!isReadOnly) onChange(val, null);
              }}
              isReadOnly={true}
              variant="unstyled"
              fontSize="4xl"
              fontWeight="bold"
              color="black"
              w="100%"
              h="auto"
              p={0}
              _focus={{ boxShadow: "none" }}
            />
            <Text fontSize="xs" color="gray.400">pieces / sheet</Text>
          </VStack>

          <Box flex={1} overflowX="auto" pb={2}>
            <Text fontSize="sm" color="gray.500" mb={3}>Select cut pattern to choose</Text>
            <Flex gap={4} wrap="nowrap">
              {patterns.map((p) => {
                const isSelected = patternId
                  ? patternId === p.id
                  : (String(value) === String(p.cutValue) && patterns.findIndex(x => String(x.cutValue) === String(value)) === patterns.indexOf(p));

                return (
                  <VStack key={p.id} spacing={2} align="center" cursor={isReadOnly ? "default" : "pointer"} onClick={() => { if (!isReadOnly) onChange(p.cutValue, p.id); }} minW="60px">
                    <Text fontSize="xs" fontWeight="bold" color="gray.600">{p.top}</Text>
                    <Box w="50px" h="50px" p={2} bg="white" border="2px solid" borderColor={isSelected ? "blue.400" : "gray.200"} borderRadius="md" position="relative" boxShadow={isSelected ? "0 0 0 1px #4299E1" : "sm"} color={isSelected ? "blue.400" : "gray.300"} transition="all 0.2s" _hover={!isReadOnly && !isSelected ? { borderColor: "gray.300", color: "gray.400" } : {}}>
                      {isSelected && <Box position="absolute" top="-4px" left="-4px" w="10px" h="10px" bg="red.500" borderRadius="full" border="2px solid white" />}
                      {p.render()}
                    </Box>
                    <Text fontSize="10px" color={isSelected ? "blue.500" : "gray.400"} textAlign="center" fontWeight="bold">{p.label}</Text>
                    {p.subLabel && <Text fontSize="9px" color={isSelected ? "blue.400" : "gray.500"} textAlign="center" mt={-1}>{p.subLabel}</Text>}
                  </VStack>
                );
              })}
            </Flex>
          </Box>
        </Flex>
      </Box>
      {error && <Text color="red.500" fontSize="xs" mt={1}>{error}</Text>}
    </FormControl>
  );
};


export default PaperCutSelector;
