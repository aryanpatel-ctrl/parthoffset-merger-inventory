import { Box, Flex, Skeleton, SkeletonText } from "@chakra-ui/react";

/**
 * A document page while it is read (Fiori: a skeleton on the first load, never a bare spinner or a line of text): the
 * head, a row of facts and a body, where they will be. `name` is read out to a screen reader.
 */
export default function DocLoading({ name = "document" }) {
  return (
    <Box px={{ base: 3, md: 5 }} py={4} aria-busy="true" aria-label={`Reading the ${name}`} data-testid="doc-loading">
      <Flex justify="space-between" align="center" mb={4}>
        <Box><Skeleton h="22px" w="180px" mb={2} /><Skeleton h="14px" w="240px" /></Box>
        <Skeleton h="32px" w="140px" borderRadius="md" />
      </Flex>
      <Skeleton h="36px" mb={4} borderRadius="md" />
      <Flex gap={8} mb={6} wrap="wrap">{[0, 1, 2, 3, 4].map((i) => <Box key={i}><Skeleton h="12px" w="70px" mb={2} /><Skeleton h="18px" w="100px" /></Box>)}</Flex>
      <SkeletonText noOfLines={6} spacing={3} skeletonHeight="12px" />
    </Box>
  );
}
