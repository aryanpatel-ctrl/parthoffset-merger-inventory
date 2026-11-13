import { Box, Table, Tbody, Td, Text, Tr } from "@chakra-ui/react";
import { FiAlertTriangle, FiCheck, FiX } from "react-icons/fi";
import { FieldSection } from "../../../shared/doc";
import { formatDateTime } from "../../../shared/doc/format.js";

const MARK = {
  ok: { Icon: FiCheck, color: "indicator.green.fg" },
  warn: { Icon: FiAlertTriangle, color: "indicator.orange.fg" },
  block: { Icon: FiX, color: "indicator.red.fg" },
};

const Checks = ({ items }) => (
  <Table size="sm" data-testid="ready-check">
    <Tbody>
      {items.map((item) => {
        const { Icon, color } = MARK[item.state];
        return (
          <Tr key={item.key} data-testid={`ready-${item.state}`}>
            <Td w="28px" pr={0}><Box as={Icon} color={color} boxSize="14px" aria-label={item.state} /></Td>
            <Td w="220px" color="fg.default">{item.label}</Td>
            <Td>{item.detail}</Td>
          </Tr>
        );
      })}
    </Tbody>
  </Table>
);

/**
 * The Release tab: what stands in the way now, for an open job; once released, how it stands now and, below, what was true
 * at that moment, kept as it was and labelled so (a document keeps its decision-time figures), with the reason given for
 * any warning.
 */
export default function JobReadyCheck({ check, release, released }) {
  if (released && release) {
    // Now first (owner 2026-11-11: a Die Drawing done after the release still read as open), then the release's own
    // record, kept as it was for the audit
    return (
      <>
        {!!check?.items?.length && (
          <FieldSection label="Now">
            <Checks items={check.items} />
          </FieldSection>
        )}
        <FieldSection label={`As it stood at release, ${formatDateTime(release.releasedAt)}`}>
          <Checks items={release.checks ?? []} />
          {release.warningReason && <Text mt={2} fontSize="xs" color="fg.subtle">Released with these warnings because: {release.warningReason}</Text>}
        </FieldSection>
      </>
    );
  }
  return (
    <FieldSection label="What a release checks, now">
      <Checks items={check?.items ?? []} />
    </FieldSection>
  );
}
