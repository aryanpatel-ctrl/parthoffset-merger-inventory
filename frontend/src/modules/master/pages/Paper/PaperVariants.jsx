import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { Badge, Box, Checkbox, Flex, Input, InputGroup, InputLeftElement, Link, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import { SearchIcon } from "@chakra-ui/icons";
import apiClient from "../../../../api/client";

const num = (n) => Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 });
// "23 x 36 in" (or cm): its two numbers and unit, for the size in the other unit
const sizeParts = (size) => {
  const m = String(size || "").match(/([\d.]+)\s*[x×]\s*([\d.]+)\s*(in|cm)?/i);
  return m ? { a: Number(m[1]), b: Number(m[2]), unit: (m[3] || "in").toLowerCase() } : null;
};
const otherUnit = (size) => {
  const s = sizeParts(size);
  if (!s) return "-";
  return s.unit === "cm" ? `${(s.a / 2.54).toFixed(2)} × ${(s.b / 2.54).toFixed(2)} in` : `${(s.a * 2.54).toFixed(1)} × ${(s.b * 2.54).toFixed(1)} cm`;
};
const TH = { fontSize: "0.7rem", fontWeight: "bold", py: 2, px: 3, textTransform: "uppercase", color: "gray.600", bg: "gray.50", position: "sticky", top: 0, zIndex: 1 };

/**
 * A paper's template and its variants (ERPNext: the template's Variants on the item dashboard; report 2026-12-01): every
 * size of its quality, GSM and mill with each one's stock, each opening that paper; the template's own page. Owner
 * 2026-12-02 (the long list pushed the form down): under the form, this paper first, a search by size or code, In stock
 * only, the sizes in both units, scrolled within the panel. Read from GET /paper/:id/variants
 */
export default function PaperVariants({ paperId }) {
  const [data, setData] = useState(null);
  const [search, setSearch] = useState("");
  const [inStock, setInStock] = useState(false);
  useEffect(() => {
    let live = true;
    if (!paperId) return undefined;
    apiClient.get(`/paper/${paperId}/variants`).then((res) => { if (live) setData(res.data || null); }).catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [paperId]);

  const list = useMemo(() => data?.variants || [], [data]);
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase().replace(/\s*[x×*]\s*/g, "x").split(/\s+/).filter(Boolean);
    return list
      .filter((p) => p.current || !inStock || Number(p.stock) > 0)
      .filter((p) => p.current || !words.length || words.every((w) => `${p.code} ${String(p.size || "").replace(/\s*x\s*/g, "x")}`.toLowerCase().includes(w)))
      .sort((a, b) => (b.current ? 1 : 0) - (a.current ? 1 : 0));
  }, [list, search, inStock]);

  if (!data?.template) return null;
  const withStock = list.filter((p) => Number(p.stock) > 0);
  const total = withStock.reduce((t, p) => t + Number(p.stock), 0);
  const unit = list.find((p) => p.stockUom)?.stockUom || "";

  return (
    <Box w="100%" mt={6} border="1px solid" borderColor="gray.200" borderRadius="lg" overflow="hidden" data-testid="paper-variants">
      <Flex justify="space-between" align={{ base: "flex-start", md: "center" }} direction={{ base: "column", md: "row" }} gap={3} px={4} py={3} bg="gray.50" borderBottom="1px solid" borderColor="gray.200">
        <Box>
          <Text fontSize="sm" fontWeight="600" color="gray.800">
            {`Sizes of ${data.template.name}`}
          </Text>
          <Text fontSize="xs" color="gray.600">
            {`${list.length} size${list.length === 1 ? "" : "s"} of the same quality, GSM and mill · ${withStock.length} in stock${withStock.length ? `, ${num(total)} ${unit} in all` : ""}`}
          </Text>
        </Box>
        <Flex align="center" gap={4} wrap="wrap">
          <InputGroup size="sm" w={{ base: "100%", md: "16rem" }}>
            <InputLeftElement pointerEvents="none"><SearchIcon color="gray.400" /></InputLeftElement>
            <Input placeholder="Search a size (23x36) or code" value={search} onChange={(e) => setSearch(e.target.value)} bg="white" borderRadius="md" data-testid="variants-search" />
          </InputGroup>
          <Checkbox size="sm" isChecked={inStock} onChange={(e) => setInStock(e.target.checked)} data-testid="variants-in-stock">In stock only</Checkbox>
          <Link as={RouterLink} to={`/admin/item-templates/${data.template._id}`} fontSize="xs" color="blue.600" whiteSpace="nowrap">Open template</Link>
        </Flex>
      </Flex>
      <Box maxH="22rem" overflowY="auto">
        <Table size="sm">
          <Thead>
            <Tr>
              <Th {...TH}>Code</Th>
              <Th {...TH}>Size</Th>
              <Th {...TH}>Size (other unit)</Th>
              <Th {...TH} isNumeric>Stock</Th>
              <Th {...TH}>Status</Th>
            </Tr>
          </Thead>
          <Tbody>
            {shown.map((p) => {
              const stock = Number(p.stock || 0);
              return (
                <Tr key={p._id} bg={p.current ? "blue.50" : undefined} _hover={p.current ? undefined : { bg: "gray.50" }} data-testid={`variant-${p.code}`}>
                  <Td px={3} fontSize="xs" whiteSpace="nowrap">
                    {p.current
                      ? <Flex align="center" gap={2}><Text as="span" fontWeight="600">{p.code}</Text><Badge colorScheme="blue" variant="subtle" fontSize="10px">This paper</Badge></Flex>
                      : <Link as={RouterLink} to={`/admin/paper/update/${p._id}`} color="blue.600" fontWeight="500">{p.code}</Link>}
                  </Td>
                  <Td px={3} fontSize="xs" fontWeight="600" whiteSpace="nowrap">{p.size || "-"}</Td>
                  <Td px={3} fontSize="xs" color="gray.600" whiteSpace="nowrap">{otherUnit(p.size)}</Td>
                  <Td px={3} fontSize="xs" isNumeric fontWeight={stock > 0 ? "600" : "normal"} color={stock > 0 ? "green.600" : "gray.400"} whiteSpace="nowrap">
                    {stock > 0 ? `${num(stock)} ${p.stockUom || ""}` : "No stock"}
                  </Td>
                  <Td px={3} fontSize="xs">{p.status === 1 ? <Badge colorScheme="green" variant="subtle">Active</Badge> : <Badge variant="subtle">Inactive</Badge>}</Td>
                </Tr>
              );
            })}
            {shown.length <= 1 && (search || inStock) && (
              <Tr><Td colSpan={5} py={4} textAlign="center" fontSize="xs" color="gray.500">{search ? `No other size matches "${search}"` : "No other size is in stock"}</Td></Tr>
            )}
          </Tbody>
        </Table>
      </Box>
    </Box>
  );
}
