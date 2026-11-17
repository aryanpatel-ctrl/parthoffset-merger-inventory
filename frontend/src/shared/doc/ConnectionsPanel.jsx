import { Box, HStack, IconButton, Link, SimpleGrid, Skeleton, Text, Tooltip, VStack } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { FiPlus } from "react-icons/fi";
import { useErpLook } from "./docLook";
import { ERP } from "../erp/erpTokens";

const MAX_LISTED = 5;
const countText = (n) => (n > 99 ? "99+" : String(n));

/**
 * Linked documents of a document (UI standard §3.7), in the Connections tab: groups ("Source", "Purchase",
 * "Stock") of cards, one per linked doctype, with the count (hidden when 0) and a "+" to create one from this
 * document (only when the user may and the document allows it now).
 * Deviation from Frappe: our lists cannot yet be opened filtered to one document, so each card lists its
 * documents (up to 5, newest first) as links instead of linking the doctype name to a filtered list.
 *
 * @param {Array<{label, items: Array<{label, count, docs?: [{label, to?, onClick?, status?}], onCreate?, createLabel?, onOpen?}>}>} groups
 * @param {"tab"|"side"} variant - "side": the narrow right panel (under the history lines): one block per linked
 *   doctype, its documents one per line (user request 2026-10-23)
 */
export default function ConnectionsPanel({ groups = [], isLoading = false, variant = "tab" }) {
  const erp = useErpLook();
  const shown = groups.filter((g) => g && g.items?.length);
  if (shown.length === 0) return null;
  // ERPNext's dashboard boxes on the page; in the narrow right panel (the GRN page keeps it, owner 2026-11-16) the list
  if (erp && variant !== "side") return <ErpConnections groups={shown} />;
  if (variant === "side") return <SideConnections items={shown.flatMap((g) => g.items)} isLoading={isLoading} />;
  return (
    <SimpleGrid columns={{ base: 1, md: 2, xl: 3 }} spacing={6}>
      {shown.map((g) => (
        <Box key={g.label}>
          <Text fontSize="md" fontWeight="medium" color="fg.default" mb={2}>{g.label}</Text>
          <VStack align="stretch" spacing={2}>
            {g.items.map((item) => {
              const count = Number(item.count) || 0;
              const docs = item.docs || [];
              return (
                <Box key={item.label} border="1px solid" borderColor="border.default" borderRadius="md" px={2} py={1} maxW={{ md: "320px" }}>
                  <HStack justify="space-between" spacing={2} minH="28px">
                    <HStack spacing={2} minW={0}>
                      <Text
                        as={item.onOpen && count ? "button" : "span"}
                        type={item.onOpen && count ? "button" : undefined}
                        onClick={count ? item.onOpen : undefined}
                        fontSize="sm"
                        color={count ? "fg.default" : "fg.subtle"}
                        _hover={item.onOpen && count ? { textDecoration: "underline" } : undefined}
                        noOfLines={1}
                      >
                        {item.label}
                      </Text>
                      {isLoading ? (
                        <Skeleton h="16px" w="20px" borderRadius="full" />
                      ) : count > 0 && (
                        <Box as="span" px="6px" borderRadius="full" bg="bg.muted" fontSize="xs" color="fg.muted" lineHeight="18px">
                          {countText(count)}
                        </Box>
                      )}
                    </HStack>
                    {item.onCreate && (
                      <Tooltip label={item.createLabel || `New ${item.label}`}>
                        <IconButton aria-label={item.createLabel || `New ${item.label}`} icon={<FiPlus />} size="xs" variant="secondary" onClick={item.onCreate} />
                      </Tooltip>
                    )}
                  </HStack>
                  {docs.length > 0 && (
                    <VStack align="stretch" spacing={0} pb={1}>
                      {docs.slice(0, MAX_LISTED).map((d) => (
                        <HStack key={d.label} spacing={2} fontSize="xs">
                          {d.to ? (
                            <Link as={RouterLink} to={d.to} color="fg.default" _hover={{ textDecoration: "underline" }}>{d.label}</Link>
                          ) : d.onClick ? (
                            <Link as="button" type="button" onClick={d.onClick} color="fg.default" _hover={{ textDecoration: "underline" }}>{d.label}</Link>
                          ) : (
                            <Text as="span">{d.label}</Text>
                          )}
                          {d.status && <Text as="span" color="fg.subtle">· {d.status}</Text>}
                        </HStack>
                      ))}
                      {docs.length > MAX_LISTED && (
                        <Text fontSize="xs" color="fg.subtle">and {docs.length - MAX_LISTED} more</Text>
                      )}
                    </VStack>
                  )}
                </Box>
              );
            })}
          </VStack>
        </Box>
      ))}
    </SimpleGrid>
  );
}

/** One linked document: a link (or a button), its status muted after it */
function DocLink({ doc }) {
  const common = { fontSize: "sm", color: "fg.default", noOfLines: 1, _hover: { textDecoration: "underline" } };
  return (
    <HStack spacing={1} minW={0}>
      {doc.to ? (
        <Link as={RouterLink} to={doc.to} {...common}>{doc.label}</Link>
      ) : doc.onClick ? (
        <Link as="button" type="button" onClick={doc.onClick} textAlign="left" {...common}>{doc.label}</Link>
      ) : (
        <Text as="span" fontSize="sm" noOfLines={1}>{doc.label}</Text>
      )}
      {doc.status && <Text as="span" fontSize="xs" color="fg.subtle" whiteSpace="nowrap">· {doc.status}</Text>}
    </HStack>
  );
}

/** Connections in the narrow side panel: a heading, then per linked doctype its name, count and documents */
function SideConnections({ items, isLoading }) {
  return (
    <Box as="section" aria-label="Connections">
      <Text fontSize="xs" fontWeight="semibold" color="fg.muted" textTransform="uppercase" letterSpacing="wider" mb={2}>Connections</Text>
      <VStack align="stretch" spacing={2}>
        {items.map((item) => {
          const count = Number(item.count) || 0;
          const docs = item.docs || [];
          return (
            <Box key={item.label} border="1px solid" borderColor="border.default" borderRadius="md" px={3} py={2}>
              <HStack justify="space-between" spacing={2}>
                <Text fontSize="xs" fontWeight="medium" color="fg.muted">{item.label}</Text>
                <HStack spacing={1}>
                  {isLoading ? <Skeleton h="16px" w="20px" borderRadius="full" /> : (
                    <Box as="span" px="6px" borderRadius="full" bg={count ? "bg.muted" : "transparent"} fontSize="xs" color={count ? "fg.default" : "fg.subtle"} lineHeight="18px">
                      {countText(count)}
                    </Box>
                  )}
                  {item.onCreate && (
                    <Tooltip label={item.createLabel || `New ${item.label}`}>
                      <IconButton aria-label={item.createLabel || `New ${item.label}`} icon={<FiPlus />} size="xs" variant="ghost" onClick={item.onCreate} />
                    </Tooltip>
                  )}
                </HStack>
              </HStack>
              {docs.length > 0 ? (
                <VStack align="stretch" spacing={0.5} mt={1}>
                  {docs.slice(0, MAX_LISTED).map((d) => <DocLink key={d.label + (d.to || "")} doc={d} />)}
                  {docs.length > MAX_LISTED && <Text fontSize="xs" color="fg.subtle">and {docs.length - MAX_LISTED} more</Text>}
                </VStack>
              ) : (
                <Text fontSize="xs" color="fg.subtle" mt={1}>None yet</Text>
              )}
            </Box>
          );
        })}
      </VStack>
    </Box>
  );
}

/**
 * ERPNext's form dashboard (its Connections): each group's head, then a 250px box per document type with its count, and
 * here the linked documents' numbers as links (ERPNext opens the filtered list from the box)
 */
function ErpConnections({ groups }) {
  return (
    <Box display="grid" gridTemplateColumns={{ base: "1fr", md: "repeat(3, minmax(0, 250px))" }} columnGap="50px" rowGap="20px" data-testid="erp-connections">
      {groups.map((g) => (
        <Box key={g.label}>
          <Text fontSize="14px" fontWeight={500} color={ERP.text} mb="12px">{g.label}</Text>
          {g.items.map((item) => {
            const count = Number(item.count) || 0;
            return (
              <Box key={item.label} border="1px solid" borderColor={ERP.border} borderRadius={ERP.radius} px="12px" py="9px" mb="10px" data-testid={`connection-${item.label}`}>
                <HStack spacing="8px" fontSize="14px" color={count ? ERP.text : ERP.light}>
                  <Text as="span" noOfLines={1}>{item.label}</Text>
                  {count > 0 && <Box as="span" px="6px" borderRadius="full" bg={ERP.control} color={ERP.label} fontSize="12px" lineHeight="18px">{count}</Box>}
                </HStack>
                {(item.docs || []).length > 0 && (
                  <HStack spacing="10px" mt="4px" flexWrap="wrap">
                    {item.docs.map((d) => (d.to
                      ? <Text key={d.label} as={RouterLink} to={d.to} fontSize="13px" color={ERP.label} textDecoration="underline" _hover={{ color: ERP.heading }}>{d.label}</Text>
                      : <Text key={d.label} fontSize="13px" color={ERP.light}>{d.label}</Text>))}
                  </HStack>
                )}
              </Box>
            );
          })}
        </Box>
      ))}
    </Box>
  );
}
