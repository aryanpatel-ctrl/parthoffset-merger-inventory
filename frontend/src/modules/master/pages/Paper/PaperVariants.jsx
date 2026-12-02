import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Badge, Box, Flex, Link, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../../api/client";

/**
 * A paper's template and its variants (ERPNext: the template's Variants on the item dashboard; report 2026-12-01): every
 * size of its quality, GSM and mill with each one's stock, each opening that paper; the template's own page. Read from
 * GET /paper/:id/variants
 */
export default function PaperVariants({ paperId }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    let live = true;
    if (!paperId) return undefined;
    apiClient.get(`/paper/${paperId}/variants`).then((res) => { if (live) setData(res.data || null); }).catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [paperId]);
  if (!data?.template) return null;
  const list = data.variants || [];
  return (
    <Box w="100%" mt={4} border="1px solid" borderColor="gray.200" borderRadius="md" p={3} data-testid="paper-variants">
      <Flex justify="space-between" align="center" mb={2}>
        <Text fontSize="sm" fontWeight="600">
          Variants of {data.template.name} <Text as="span" fontWeight="normal" color="gray.500">({list.length} size{list.length === 1 ? "" : "s"})</Text>
        </Text>
        <Link as={RouterLink} to={`/admin/item-templates/${data.template._id}`} fontSize="xs" color="blue.600">Open template</Link>
      </Flex>
      <Table size="sm">
        <Thead><Tr><Th>Code</Th><Th>Size</Th><Th isNumeric>Stock</Th><Th>Status</Th></Tr></Thead>
        <Tbody>
          {list.map((p) => (
            <Tr key={p._id} bg={p.current ? "blue.50" : undefined}>
              <Td fontSize="xs">{p.current ? <Text as="span" fontWeight="600">{p.code} (this paper)</Text> : <Link as={RouterLink} to={`/admin/paper/update/${p._id}`} color="blue.600">{p.code}</Link>}</Td>
              <Td fontSize="xs">{p.size || "-"}</Td>
              <Td fontSize="xs" isNumeric>{Number(p.stock || 0).toLocaleString("en-IN")} {p.stockUom}</Td>
              <Td fontSize="xs">{p.status === 1 ? <Badge colorScheme="green">Active</Badge> : <Badge>Inactive</Badge>}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}
