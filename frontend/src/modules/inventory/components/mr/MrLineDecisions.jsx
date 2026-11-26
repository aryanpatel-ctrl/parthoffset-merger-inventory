import { memo } from "react";
import { Box, Button, ButtonGroup, Checkbox, HStack, Input, Text, VStack } from "@chakra-ui/react";
import { formatNumber } from "../../../../shared/doc";
import { LINE_DECISIONS, asked, decisionSummary, isCut, isDecisionChanged, qtyError } from "../../utils/mrLineDecision";
import { askedAtDecision, isCutAtDecision } from "./reviewFigures";

/**
 * Per-line review of an MR (SAP item-wise release / PeopleSoft line approval): the approver approves (in full or
 * less), holds or rejects each item; a rejection or a reduced approval needs a reason, a hold is just the status. Read cells show the decision
 * on the MR page; the editor and the bulk bar are used in Inventory › Review.
 */
/** Read: the decision saved on the line */
export function DecisionCell({ row, rows = [] }) {
  const r = row.review;
  // Another paper taken for a line (owner 2026-11-23): it follows that line
  if (row.alternativeOf) {
    const parent = rows.find((x) => String(x._id) === String(row.alternativeOf));
    return (
      <Box minW="140px" data-testid="decision-instead">
        <Text as="span" fontSize="sm" fontWeight="medium">{r?.decision && r.decision !== "pending" ? (r.decision === "approved" ? "Approved" : r.decision === "held" ? "On hold" : "Rejected") : "Follows its line"}</Text>
        {parent && <Text fontSize="xs" color="fg.muted">{`Instead of ${parent.itemName} (line ${parent.lineNo ?? ""})`}</Text>}
      </Box>
    );
  }
  if (!r?.decision) return <Text as="span" color="fg.subtle">—</Text>;
  // Rejected before, changed and sent back by the requester: waiting for the approver again
  if (r.decision === "pending") {
    return (
      <Box minW="140px">
        <Text as="span" fontWeight="medium" color="indicator.orange.fg" whiteSpace="nowrap">{r.jobCard ? "From the Job Card" : r.sentBack ? "Sent back by buyer" : "Resubmitted"}</Text>
        {r.previousReason && <Text fontSize="xs" color="fg.muted">{r.jobCard ? r.previousReason : `${r.sentBack ? "Reason" : "Was rejected"}: ${r.previousReason}`}</Text>}
      </Box>
    );
  }
  // As decided: the quantity asked then (a substitute accepted later lowers the line, not the decision)
  const cut = isCutAtDecision(row);
  const head = {
    approved: cut ? `Approved ${formatNumber(r.approvedQty)} of ${formatNumber(askedAtDecision(row))}` : "Approved",
    hold: "On hold",
    rejected: "Rejected",
  }[r.decision];
  const color = { approved: "indicator.green.fg", hold: "indicator.orange.fg", rejected: "indicator.red.fg" }[r.decision];
  return (
    <Box minW="140px">
      <Text as="span" fontWeight="medium" color={color} whiteSpace="nowrap">{head}</Text>
      {r.reason && r.decision !== "hold" && <Text fontSize="xs" color="fg.muted">{r.reason}</Text>}
    </Box>
  );
}

/**
 * Review: Approve / Hold / Reject for one line, the approved quantity and the reason.
 * Edit decisions (an approved MR, user decision 2026-10-25): `initial` is the line's decision as it stands (shown
 * active); a change asks its reason (hold / reject / approve less); `locked` greys the buttons and says why (e.g. "In
 * RFQ-2026-0012: cancel it first").
 */
// Memoised: typing in one line re-renders only that line (onDecision must be stable: useCallback in the page)
// fixedQty: a Job Card's MR, approved for what the Job Card asks, never less (owner 2026-11-11: change the Job Card instead)
export const DecisionEditor = memo(function DecisionEditor({ row, lineId, value = {}, onDecision, error, initial = null, locked = "", fixedQty = false }) {
  const name = row.itemName;
  const set = (patch) => onDecision(lineId, { ...value, ...patch });
  const editing = !!initial;
  const changed = editing && isDecisionChanged(value, initial, row);
  // The chosen decision clicked again: unselected (nothing chosen, its quantity and reason cleared); when editing a
  // decision taken, back to that decision
  const choose = (key) => (value.decision === key ? onDecision(lineId, editing ? { ...initial } : {}) : set({ decision: key }));
  const needsReason = editing
    ? changed && (value.decision === "rejected" || isCut(value, row) || (value.decision === "hold" && row.review?.decision !== "pending"))
    : value.decision === "rejected" || isCut(value, row);
  if (locked) {
    return (
      <VStack align="stretch" spacing={1} minW="230px" data-locked="true">
        <ButtonGroup size="xs" isAttached variant="outline">
          {LINE_DECISIONS.map((o) => (
            <Button key={o.key} aria-label={`${o.label} ${name}`} aria-pressed={value.decision === o.key} isDisabled
              variant={value.decision === o.key ? "solid" : "outline"} colorScheme={value.decision === o.key ? o.colorScheme : "gray"}>
              {o.label}
            </Button>
          ))}
        </ButtonGroup>
        <Text fontSize="xs" color="fg.muted" data-testid="decision-locked">{locked}</Text>
      </VStack>
    );
  }
  // Checked while typing: never more than asked, never 0 or below (the reason is checked on Submit)
  const qtyProblem = qtyError(value, row);
  const shownError = qtyProblem || error;
  return (
    <VStack align="stretch" spacing={1} minW="230px">
      {row.review?.decision === "pending" && (
        <Text fontSize="xs" color="indicator.orange.fg">
          {row.review.jobCard
            ? `From the Job Card${row.review.previousReason ? ` · ${row.review.previousReason}` : ""}`
            : row.review.sentBack
            ? `Sent back by buyer${row.review.previousReason ? ` · ${row.review.previousReason}` : ""}`
            : `Resubmitted${row.review.previousReason ? ` · was rejected: ${row.review.previousReason}` : ""}`}
        </Text>
      )}
      <ButtonGroup size="xs" isAttached variant="outline">
        {LINE_DECISIONS.map((o) => (
          <Button
            key={o.key}
            aria-label={`${o.label} ${name}`}
            aria-pressed={value.decision === o.key}
            variant={value.decision === o.key ? "solid" : "outline"}
            colorScheme={value.decision === o.key ? o.colorScheme : "gray"}
            onClick={() => choose(o.key)}
          >
            {o.label}
          </Button>
        ))}
      </ButtonGroup>
      {value.decision === "approved" && fixedQty && (
        <Text fontSize="xs" color="fg.muted" data-testid="approve-fixed">{`Approve all ${formatNumber(asked(row))} ${row.unit || ""}, as the Job Card asks`}</Text>
      )}
      {value.decision === "approved" && !fixedQty && (
        <HStack spacing={2}>
          <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">Approve</Text>
          <Input
            size="xs"
            type="number"
            w="90px"
            min={0}
            max={asked(row)}
            step="any"
            aria-label={`Approved quantity ${name}`}
            aria-invalid={!!qtyProblem}
            isInvalid={!!qtyProblem}
            value={value.approvedQty ?? asked(row)}
            onChange={(e) => set({ approvedQty: e.target.value })}
          />
          <Text fontSize="xs" color="fg.muted" whiteSpace="nowrap">of {formatNumber(asked(row))} {row.unit}</Text>
        </HStack>
      )}
      {needsReason && !qtyProblem && (
        <Input
          size="xs"
          aria-label={`Reason ${name}`}
          placeholder={value.decision === "rejected" ? "Why reject? e.g. not needed for this build"
            : value.decision === "hold" ? "Why hold? e.g. client payment pending" : "Why less? e.g. only 300 needed this month"}
          value={value.reason || ""}
          maxLength={500}
          isInvalid={!!error}
          onChange={(e) => set({ reason: e.target.value })}
        />
      )}
      {/* Editing a decision taken: its reason stays readable until it is changed */}
      {editing && !changed && row.review?.reason && row.review?.decision !== "pending" && (
        <Text fontSize="xs" color="fg.muted">{row.review.reason}</Text>
      )}
      {shownError && <Text fontSize="xs" color="indicator.red.fg" role="alert">{shownError}</Text>}
    </VStack>
  );
});

/** Review: select every line / the ticked lines get one decision at once (500-item MRs) */
export function DecisionBar({ rows, selected, onSelect, onApply, decisions }) {
  const ids = rows.map((r) => String(r._id));
  const allTicked = ids.length > 0 && ids.every((id) => selected.has(id));
  const summary = decisionSummary(rows, decisions);
  return (
    <HStack spacing={3} flexWrap="wrap" mb={2} data-testid="mr-decision-bar">
      <Checkbox size="sm" isChecked={allTicked} isIndeterminate={!allTicked && selected.size > 0} onChange={() => onSelect(allTicked ? new Set() : new Set(ids))}>
        <Text fontSize="xs">Select all</Text>
      </Checkbox>
      <Text fontSize="xs" color="fg.muted">{selected.size ? `${selected.size} selected:` : "Tick items to decide them together"}</Text>
      {selected.size > 0 && (
        <ButtonGroup size="xs" variant="outline">
          {LINE_DECISIONS.map((o) => (
            <Button key={o.key} colorScheme={o.colorScheme} onClick={() => onApply(o.key)}>{`${o.label} selected`}</Button>
          ))}
        </ButtonGroup>
      )}
      {summary && <Text fontSize="xs" color="fg.muted" ml="auto">{summary}</Text>}
    </HStack>
  );
}

/** Review: the tick box of one line (memoised: ticking one line re-renders only that box) */
export const SelectCell = memo(function SelectCell({ itemName, lineId, isChecked, onToggle }) {
  return <Checkbox size="sm" aria-label={`Select ${itemName}`} isChecked={isChecked} onChange={() => onToggle(lineId)} />;
});
