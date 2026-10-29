import { Link as RouterLink } from "react-router-dom";
import { Box, Flex, Link, Text } from "@chakra-ui/react";
import { FieldSection, formatDateTime, formatNumber, formatQty } from "../../../shared/doc";
import { viewUrlOf } from "../utils/docLifecycle";

/**
 * After QC (user request 2026-10-25): what happened to a GRN's rejected goods, from its purchase return(s). The QC
 * result stays as recorded; the server works this out each time (GRN detail `afterQc`, services/grnAfterQc.js).
 */

/** The second row under a QC line: what followed and what is in stock from this receipt in the end */
export const afterQcRowOf = (grn, index) => {
  const line = (grn?.afterQc?.lines || []).find((l) => l.index === index);
  if (!line) return null;
  return (
    <Text fontSize="sm" color="fg.default" data-testid={`after-qc-line-${index}`}>
      <Text as="span" color="fg.muted">↳ After QC: </Text>
      <Text as="span" color={line.open ? "indicator.orange.fg" : "fg.default"}>{line.text || "not decided yet"}</Text>
      <Text as="span" color="fg.muted"> · In stock from this receipt: </Text>
      <Text as="span" fontWeight="medium" color={line.open ? "fg.default" : "indicator.green.fg"}>{formatNumber(line.inStockQty)} of {formatQty(line.receivedQty, line.unit)}</Text>
    </Text>
  );
};

/** The story after QC, oldest first: each step with when, who and the purchase return it was on */
export default function AfterQcSection({ grn, id = "after-qc" }) {
  const events = grn?.afterQc?.events || [];
  if (!events.length) return null;
  return (
    <FieldSection label="After QC: what happened to the rejected goods" id={id}>
      <Box as="ol" listStyleType="none" m={0} p={0} data-testid="after-qc-events">
        {events.map((e, i) => (
          <Flex as="li" key={`${e.at}-${i}`} gap={3} py={1.5} borderTop={i ? "1px solid" : undefined} borderColor="border.default" fontSize="sm" wrap="wrap">
            <Text color="fg.subtle" minW="150px" sx={{ fontVariantNumeric: "tabular-nums" }}>{e.at ? formatDateTime(e.at) : "—"}</Text>
            <Text color="fg.default" flex="1" minW="220px">
              {e.text}
              {e.by ? <Text as="span" color="fg.muted"> · {e.by}</Text> : null}
            </Text>
            {e.doc?.id && (
              <Link as={RouterLink} to={viewUrlOf("purchaseReturn", e.doc.id)} textDecoration="underline" color="fg.muted" whiteSpace="nowrap">{e.doc.number}</Link>
            )}
          </Flex>
        ))}
      </Box>
    </FieldSection>
  );
}
