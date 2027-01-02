import { useEffect, useMemo, useState } from "react";
import { Box, Button, FormControl, HStack, Input, Link, Select, Text, Tooltip } from "@chakra-ui/react";
import { Link as RouterLink } from "react-router-dom";
import { ItemsGrid, FieldGrid, formatDate, formatNumber, formatQty } from "../../../../shared/doc";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import { useMultipleDropdowns, clearDropdownCache } from "../../../../hooks/useDropdownData";
import { useRemoteSearch, mergeById } from "../../../../hooks/useRemoteSearch";
import { usePermission } from "../../../../hooks/usePermission";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import PaperFormModal from "../../../master/pages/Paper/PaperFormModal";
import InkAndChemicalFormModal from "../../../master/pages/InkAndChemical/InkAndChemicalFormModal";
import { canUndoSend, itemSpecOf } from "../../utils/materialRequisition";
import useInventoryEnums from "../../hooks/useInventoryEnums";
import { docUrlOf } from "../../utils/docLifecycle";
import { DecisionCell, DecisionEditor, SelectCell } from "./MrLineDecisions";
import LineStockPopup from "./LineStockPopup";
import SubstituteSign from "./SubstituteSign";
import { askedAtDecision, figuresWhen, isCutAtDecision, projectedFigure, reviewFigures, substitutedQty } from "./reviewFigures";
import {
  duplicateLines, idOf, inkLabel, isProcessColour, newItem, paperLabel, withInk, withPaper,
} from "./mrForm";
import { ProjectedBreakdown, ProjectedHint } from "../reorder/ProjectedStock";
import { useMasterData } from "../../../../Admin/context/MasterDataContext";

// Select value for a paper row's saved name when the row isn't linked to an active Paper
const SAVED_PAPER_OPTION = "__saved_paper__";
const SAVED_INK_OPTION = "__saved_ink__";
const dash = "—";

/** Item name with "{Type} · {spec}" under it */
const ItemCell = ({ row, mrId }) => {
  const { labelOf: labelOfEnum } = useInventoryEnums();
  const labelOfItemType = (t) => labelOfEnum("itemTypes", t) || t;
  const spec = itemSpecOf(row);
  return (
    <Box minW="180px">
      <Text color="fg.default" fontWeight="medium">{row.itemName || row.paperType || dash}</Text>
      <Text fontSize="xs" color="fg.subtle">{[labelOfItemType(row.itemType), spec].filter(Boolean).join(" · ")}</Text>
      {/* A line split off another one: the material taken instead (MR "Accept substitute") */}
      {row.substituteOf && (
        <Text fontSize="xs" color={row.signOff?.status === "refused" ? "red.600" : "orange.700"}>
          {/^Substitute for /.test(row.remarks || "") ? row.remarks.split(":")[0] : "Substitute"}
          {row.signOff?.status === "pending" ? " · waiting for production sign-off" : row.signOff?.status === "refused" ? " · refused by production" : row.signOff?.status === "approved" ? " · signed off" : ""}
        </Text>
      )}
      {row.substitute && mrId && <SubstituteSign mrId={mrId} row={row} />}
    </Box>
  );
};

/** Row detail (read): remarks, every spec field, link to the master record */
const ReadDetail = ({ row }) => {
  const ref = idOf(row.item);
  const master = ref && row.itemType === "paper" ? `/admin/paper/update/${ref}` : ref && row.itemType === "ink" ? `/admin/ink-and-chemical/update/${ref}` : null;
  const fields = [
    [
      { name: "remarks", label: "Remarks", value: row.remarks, type: "textarea" },
      { name: "itemCode", label: "Item code", value: row.itemCode },
    ],
    [
      { name: "paperType", label: "Paper type", value: row.itemType === "paper" ? row.paperType : "" },
      { name: "gsm", label: "GSM", value: row.gsm },
      { name: "size", label: "Size", value: row.length && row.width ? `${row.length}×${row.width}` : row.size },
      { name: "finish", label: "Finish", value: row.finish },
      { name: "specification", label: "Specification", value: row.specification },
      { name: "colour", label: "Colour", value: row.itemType === "ink" ? row.colour || row.color : "" },
      { name: "filmType", label: "Film type", value: row.filmType },
      { name: "width", label: "Width (mm)", value: row.itemType === "films" ? row.width : "" },
      { name: "description", label: "Description", value: row.description },
    ],
    [
      { name: "master", label: "Master record", display: master ? <Link as={RouterLink} to={master} textDecoration="underline">{row.itemType === "paper" ? "Open paper" : "Open ink / chemical"}</Link> : null },
    ],
  ];
  const hasAny = fields.flat().some((f) => (f.display ?? f.value) !== undefined && (f.display ?? f.value) !== null && (f.display ?? f.value) !== "");
  return hasAny ? <FieldGrid mode="read" columns={fields} /> : null;
};

// Quantity asked; under it what a debit note handed to a re-order MR. In the approved items (Review step 3) an item
// approved for less shows the approved quantity, with what was asked under it; both as decided, and what was taken
// as a substitute since under them (the decision is not rewritten by it)
function QtyCell({ row, approved = false }) {
  const reorders = row.reorders || [];
  const cut = approved && isCutAtDecision(row);
  const moved = approved ? substitutedQty(row) : 0;
  return (
    <Box>
      <Text as="span">{formatQty(cut ? Number(row.review.approvedQty) : approved ? askedAtDecision(row) : row.quantity, row.unit) || dash}</Text>
      {cut && <Text fontSize="xs" color="gray.500" whiteSpace="nowrap">of {formatQty(askedAtDecision(row), row.unit)} asked</Text>}
      {moved > 0 && <Text fontSize="xs" color="gray.500" whiteSpace="nowrap">{formatQty(moved, row.unit)} taken as substitute</Text>}
      {reorders.map((m) => (
        <Text key={m._id} fontSize="xs" color="gray.500" whiteSpace="nowrap">
          {formatNumber(m.quantity)} moved to{" "}
          <Link as={RouterLink} to={docUrlOf("mr", m._id)} color="brand.500" textDecoration="underline">{m.requisitionNo}</Link>
          {" "}(debit note)
        </Text>
      ))}
    </Box>
  );
}

const num = (v) => formatNumber(v) || "0";

// Header of the Review figures: which moment they are from, on hover
const FiguresHeader = ({ label }) => (
  <Tooltip label="Decided items: as when the decision was taken (date and time under the figure). Items not decided yet: now." hasArrow placement="top">
    <Text as="span" borderBottom="1px dotted" borderColor="currentColor" cursor="help">{label}</Text>
  </Tooltip>
);

// A Review figure with when it is from under it: "at review · 23 Oct 2026, 10:15 am" (short: "at review") or "now"
const FigureWithWhen = ({ f, short = false, children }) => (
  <Box>
    {children}
    <Text fontSize="xs" color={f.kind === "now" ? "indicator.orange.fg" : "fg.subtle"} whiteSpace="nowrap">{figuresWhen(f, { short })}</Text>
  </Box>
);

// Header of the Projected column: what it is, on hover
const ProjectedHeader = () => (
  <Tooltip label="Projected stock of the item without this MR: on hand + on order + in RFQ + requested (what other MRs still buy) − wanted by approved MRs. Decided items: as at the decision; items not decided yet: now. Hover a figure for its documents." hasArrow placement="top">
    <Text as="span" borderBottom="1px dotted" borderColor="currentColor" cursor="help">Projected</Text>
  </Tooltip>
);

/** The line's projected stock (line unit), with its breakdown on hover and when it is from under it */
function ProjectedCell({ row }) {
  const f = projectedFigure(row);
  if (f.value === null) return dash;
  const frozen = f.kind !== "now";
  // Shown in the line's unit; the unit is named when the item is stocked in another one
  const other = f.breakdown?.unit && row.unit && f.breakdown.unit !== row.unit;
  return (
    <FigureWithWhen f={f} short>
      <Tooltip hasArrow placement="top" label={<ProjectedBreakdown p={f.breakdown} unit={f.unit} frozen={frozen} />} isDisabled={!f.breakdown}>
        <Text as="span" color={f.value < 0 ? "indicator.red.fg" : undefined} fontWeight="medium" cursor={f.breakdown ? "help" : undefined} data-testid="projected-cell">
          {num(f.value)}{other ? ` ${row.unit}` : ""}
        </Text>
      </Tooltip>
    </FigureWithWhen>
  );
}

/**
 * Step 3 (Inventory › Review): Send for RFQ on an approved line not sent yet, else "Sent". Only this step's own state:
 * what happens after it (RFQ, PO, receipt) is on those pages, never here (user decision 2026-10-23). A line with no
 * send flag was approved before Send for RFQ existed and counts as sent.
 */
function RfqCell({ row, rfq }) {
  const muted = (text) => <Text as="span" fontSize="sm" color="fg.subtle" whiteSpace="nowrap">{text}</Text>;
  if (row.rfqSendPending === true) {
    if (!(Number(row.toBuy) > 0)) return muted("Nothing to buy");
    if (!rfq?.canSend) return <Text as="span" fontSize="sm" color="indicator.orange.fg" whiteSpace="nowrap">Not sent</Text>;
    const lineId = String(row._id);
    return (
      <Button
        size="xs"
        colorScheme="blue"
        aria-label={`Send ${row.itemName} for RFQ`}
        isLoading={rfq.busyId === lineId}
        isDisabled={!!rfq.busyId && rfq.busyId !== lineId}
        onClick={() => rfq.onSend(lineId)}
      >
        Send for RFQ
      </Button>
    );
  }
  // Short, but a stock item: its shortfall is bought for stock from the Low stock list, not through this MR's RFQ
  // (2026-11-26: it read "Nothing to buy (in stock)" while the stock did not cover it)
  const viaLowStock = Number(row.onBuyingList) > 0 ? muted("Bought for stock (Low stock list)") : null;
  // Never sent because the stock covered it at the review (nothing to RFQ then): not "Sent"
  if (row.rfqSendPending === false && !row.rfqSentAt && row.stockAtReview && Number(row.stockAtReview.toRfq) === 0 && row.stockAtReview.toRfq !== null) {
    return viaLowStock ?? muted("Nothing to buy (in stock)");
  }
  // The same when the review's figures were not kept: never sent, nothing in an RFQ or on a PO for it, nothing to buy now
  // (2026-11-18: a Job Card's MR whose stock was all held read "Sent" on every line)
  if (row.rfqSendPending === false && !row.rfqSentAt && !row.stockAtReview && Number(row.toBuy || 0) === 0 && Number(row.rfqQty || 0) === 0 && Number(row.poQty || 0) === 0 && Number(row.onOrder || 0) === 0) {
    return viaLowStock ?? muted("Nothing to buy (in stock)");
  }
  const sent = <Text as="span" fontSize="sm" color="indicator.blue.fg" whiteSpace="nowrap">{row.rfqSentAt ? `Sent · ${formatDate(row.rfqSentAt)}` : "Sent"}</Text>;
  // Edit mode: take a send back while nothing was raised from it yet (the server checks again and names any RFQ / PO)
  if (!rfq?.canUndo || !canUndoSend(row)) return sent;
  const lineId = String(row._id);
  return (
    <HStack spacing={2}>
      {sent}
      <Button size="xs" variant="link" colorScheme="red" aria-label={`Undo send ${row.itemName}`} isDisabled={!!rfq.busyId} onClick={() => rfq.onUndo(lineId)}>
        Undo send
      </Button>
    </HStack>
  );
}

/**
 * Read mode: No. · Item · Qty, and for Inventory › Review (user decision 2026-10-22):
 *  - showStock: Available (stock this MR can use) and To RFQ (what still has to be bought), from the RFQ plan
 *  - decisionColumn: the saved decision of each line (approved / approved less / on hold / rejected, with the reason)
 *  - review: { editableIds: Set, decisions: { [lineId]: { decision, approvedQty, reason } }, onDecision(lineId, value),
 *    errors: { [lineId]: text }, selected: Set, onToggle(lineId) } - the Approve / Hold / Reject editors (callbacks stable);
 *    Edit decisions (an approved MR) also: initial: { [lineId]: decision as it stands }, locks: { [lineId]: why it
 *    cannot change }, noSelect (no tick boxes)
 *  - rowFilter: (row) => boolean, after the plan is merged (e.g. step 3 shows the approved lines only)
 *  - rfqColumn: { onSend(lineId), busyId, canSend } - step 3: a Send for RFQ button on each approved line not sent yet,
 *    else "Sent" (or "Nothing to buy" for an unsent line stock covers)
 * The MR's own page passes none of these (No. · Item · Qty only).
 */
function MrItemsRead({ items, plan, review = null, showStock = false, decisionColumn = false, rowFilter = null, rfqColumn = null, mrId = null }) {
  // The Stock ▸ popup (owner 2026-11-19): where the item is, coming, other jobs, usage
  const [stockOf, setStockOf] = useState(null);
  const rows = useMemo(() => {
    const byIndex = new Map((plan?.items || []).map((p) => [p.index, p]));
    const merged = (items || []).map((item, i) => ({ ...item, ...(byIndex.get(i) || {}), _id: item._id, review: item.review, itemName: item.itemName, unit: item.unit, quantity: item.quantity }));
    return rowFilter ? merged.filter(rowFilter) : merged;
  }, [items, plan, rowFilter]);
  const editing = (r) => !!review && review.editableIds.has(String(r._id));
  const reviewing = !!review && review.editableIds.size > 0;
  const advance = !!plan?.summary?.isAdvancePurchase;
  const columns = [
    { key: "select", label: "", hidden: !reviewing || !!review?.noSelect, render: (r) => (editing(r) ? <SelectCell itemName={r.itemName} lineId={String(r._id)} isChecked={review.selected.has(String(r._id))} onToggle={review.onToggle} /> : null) },
    { key: "item", label: "Item", render: (r) => <ItemCell row={r} mrId={mrId} /> },
    { key: "qty", label: "Qty", align: "right", render: (r) => <QtyCell row={r} approved={!!rfqColumn} /> },
    // The figures of the review (user decision 2026-10-23): a decided line shows them as the approver saw them
    // (stockAtReview, kept with the decision); a line not decided yet shows them now. Later stock, RFQs and POs
    // do not change them (buying progress is on the RFQ / PO pages). Each figure says which it is (2026-10-24):
    // "at review" with the decision's date and time, or "now"
    {
      key: "stock", label: <FiguresHeader label="Available" />, align: "right", hidden: !showStock,
      render: (r) => {
        const f = reviewFigures(r, advance);
        const button = mrId && r._id && !r.alternativeOf ? (
          <Button size="xs" variant="link" colorScheme="blue" fontSize="2xs" onClick={() => setStockOf(r)} aria-label={`Stock of ${r.itemName}`} data-testid="line-stock-open">Stock ▸</Button>
        ) : null;
        if (f.available === null) return button || dash;
        return <><FigureWithWhen f={f}>{num(f.available)}</FigureWithWhen>{button}</>;
      },
    },
    // Projected stock of the item without this MR (user decision 2026-10-26): frozen "at review" with the decision
    { key: "projected", label: <ProjectedHeader />, align: "right", hidden: !showStock, render: (r) => <ProjectedCell row={r} /> },
    {
      key: "toRfq", label: <FiguresHeader label="To RFQ" />, align: "right", hidden: !showStock,
      render: (r) => {
        const f = reviewFigures(r, advance);
        if (f.toRfq === null) return dash;
        return (
          <FigureWithWhen f={f} short>
            {f.toRfq > 0
              ? <Text as="span" color="indicator.orange.fg" fontWeight="medium">{num(f.toRfq)}</Text>
              : <Text as="span" color="fg.subtle">0</Text>}
            {Number(r.comingQty) > 0 && r.comingOn?.length > 0 && <Text fontSize="2xs" color="fg.subtle" data-testid="coming-on">Coming on {r.comingOn.join(", ")}</Text>}
            {Number(r.onBuyingList) > 0 && <Text fontSize="2xs" color="fg.subtle" data-testid="on-buying-list">{`${num(r.onBuyingList)} short: bought for stock, on the Low stock list`}</Text>}
          </FigureWithWhen>
        );
      },
    },
    {
      key: "rfq",
      label: "RFQ",
      hidden: !rfqColumn,
      render: (r) => <RfqCell row={r} rfq={rfqColumn} />,
    },
    {
      key: "decision",
      label: "Decision",
      hidden: !reviewing && !decisionColumn,
      render: (r) => (editing(r) && !r.alternativeOf
        ? (
          <DecisionEditor
            row={r}
            lineId={String(r._id)}
            value={review.decisions[String(r._id)]}
            error={review.errors?.[String(r._id)]}
            onDecision={review.onDecision}
            initial={review.initial?.[String(r._id)] || null}
            locked={review.locks?.[String(r._id)] || ""}
            fixedQty={!!review.fixedQty}
          />
        )
        : <DecisionCell row={r} rows={items || []} />),
    },
  ];
  return (
    <>
      <ItemsGrid
        mode="read"
        columns={columns}
        rows={rows}
        rowKey={(r, i) => r._id || i}
        renderExpand={(r) => <ReadDetail row={r} />}
      />
      {stockOf && <LineStockPopup mrId={mrId} line={stockOf} onClose={() => setStockOf(null)} onChosen={review?.onDecision && review?.editableIds?.has?.(String(stockOf._id)) ? review.onDecision : null} />}
    </>
  );
}

/**
 * Edit mode (draft / rejected / new): Type, Item (paper / ink from the masters with server search and
 * "+ Add new", other types as text), Spec, Qty, Unit; the row detail holds Remarks and the paper fields of a
 * line without a master paper.
 */
function MrItemsEdit({ items, onChange, errors = {}, errorLine, mrId = null }) {
  const { unitOptions: enumUnits, options: itemTypeEnums } = useInventoryEnums();
  // The item types: the server's (owner 2026-11-22: never typed here)
  const itemTypeOptions = itemTypeEnums("itemTypes");
  const { hasPermission } = usePermission();
  const { showWarning } = useCustomToast();
  const canAddPaper = hasPermission("paper_create");
  const canAddInk = hasPermission("inkAndChemical_create");

  // Papers: all active (light dropdown, cached); inks: first 100 (3,000+ exist). Typing also searches the server.
  const { data: pages, loading: optionsLoading } = useMultipleDropdowns({
    paperItems: { endpoint: "/paper", params: { status: 1 } },
    inkAndChemicalItems: { endpoint: "/ink-and-chemical", params: { status: 1, limit: 100 } },
  });
  // Owner 2026-11-21: a film's type is a lamination of the Lamination master (Master › Process Options), not a list in
  // code: the app's preloaded masters (read with the pick right every role holds)
  const laminations = useMasterData().get("laminations");
  const filmTypes = useMemo(() => (laminations || []).filter((l) => l?.name && Number(l.status ?? 1) === 1).map((l) => l.name), [laminations]);
  const { found: foundPapers, search: searchPapers } = useRemoteSearch("/paper/dropdown");
  const { found: foundInks, search: searchInks } = useRemoteSearch("/ink-and-chemical/dropdown");
  const [addedPapers, setAddedPapers] = useState([]);
  const [addedInks, setAddedInks] = useState([]);
  const papers = useMemo(() => mergeById(pages.paperItems || [], foundPapers, addedPapers), [pages.paperItems, foundPapers, addedPapers]);
  const inks = useMemo(() => mergeById(pages.inkAndChemicalItems || [], foundInks, addedInks), [pages.inkAndChemicalItems, foundInks, addedInks]);

  const [quickAdd, setQuickAdd] = useState(null); // { type: "paper" | "ink", idx, initialName }
  const [pendingPick, setPendingPick] = useState(null); // { type, idx, record }

  const replaceRow = (i, row) => onChange(items.map((r, k) => (k === i ? row : r)));
  const setField = (i, field, value) => replaceRow(i, { ...items[i], [field]: value });
  const pickPaper = (i, value) => {
    const paper = papers.find((p) => String(p._id) === String(value));
    if (paper) replaceRow(i, withPaper(items[i], paper));
  };
  const pickInk = (i, value) => {
    const ink = inks.find((p) => String(p._id) === String(value));
    if (ink) replaceRow(i, withInk(items[i], ink));
  };

  // A record made with "+ Add new" is selected in the row that asked for it (after it is in the options)
  useEffect(() => {
    if (!pendingPick) return;
    const { type, idx, record } = pendingPick;
    setPendingPick(null);
    if (!items[idx]) return;
    replaceRow(idx, type === "paper" ? withPaper(items[idx], record) : withInk(items[idx], record));
  }, [pendingPick]); // eslint-disable-line react-hooks/exhaustive-deps

  const onQuickAdded = (created) => {
    const target = quickAdd;
    setQuickAdd(null);
    if (!target || !created?._id) return;
    clearDropdownCache();
    // The dropdowns list active records only
    if (Number(created.status) !== 1) {
      showWarning("Not selected", "The new item was saved as inactive, so it can't be selected here.");
      return;
    }
    if (target.type === "paper") setAddedPapers((prev) => [...prev, created]);
    else setAddedInks((prev) => [...prev, created]);
    setPendingPick({ type: target.type, idx: target.idx, record: created });
  };

  // The same item twice (user decision 2026-10-26): the later line says where the item already is, before Save
  const duplicates = useMemo(() => duplicateLines(items), [items]);
  const err = (i, field) => (field === "item" && duplicates[i]) || errors[`row_${i}_${field}`];
  const itemError = (i) => (duplicates[i] || /already on line/.test(errors[`row_${i}_item`] || "") ? (
    <Text fontSize="xs" color="indicator.red.fg" px={2} pb={1} whiteSpace="normal" data-testid="duplicate-line-error">{duplicates[i] || errors[`row_${i}_item`]}</Text>
  ) : null);

  const itemInput = (row, i) => {
    if (row.itemType === "paper") {
      const itemId = row.item ? String(idOf(row.item)) : "";
      const inList = itemId && papers.some((p) => String(p._id) === itemId);
      // Rows saved with only a paper type name (e.g. from a Job Card), or whose paper is no longer active, keep their name
      const savedLabel = !inList && (row.itemName || row.paperType);
      const savedValue = itemId || SAVED_PAPER_OPTION;
      return (
        <FormControl isInvalid={!!err(i, "item")} minW="240px">
          <CustomSelect
            placeholder="Select paper"
            value={inList ? itemId : savedLabel ? savedValue : ""}
            onChange={(e) => { if (e.target.value && e.target.value !== SAVED_PAPER_OPTION) pickPaper(i, e.target.value); }}
            isSearchable
            onSearch={searchPapers}
            onAddNew={canAddPaper ? () => setQuickAdd({ type: "paper", idx: i }) : undefined}
            addNewLabel="Add new paper"
            isLoading={optionsLoading}
            size="sm"
          >
            {savedLabel && <option value={savedValue}>{savedLabel}</option>}
            {papers.map((p) => <option key={p._id} value={String(p._id)}>{paperLabel(p)}</option>)}
          </CustomSelect>
        </FormControl>
      );
    }
    if (row.itemType === "ink") {
      if (isProcessColour(row)) return <Text color="fg.default" minW="160px">{row.itemName || row.colour}</Text>;
      const itemId = row.item ? String(idOf(row.item)) : "";
      const inList = itemId && inks.some((p) => String(p._id) === itemId);
      const savedLabel = !inList && row.itemName && row.itemName !== "Select Pantone Color" ? row.itemName : "";
      return (
        <FormControl isInvalid={!!err(i, "item")} minW="220px">
          <CustomSelect
            placeholder="Select ink / chemical"
            value={inList ? itemId : savedLabel ? itemId || SAVED_INK_OPTION : ""}
            onChange={(e) => { if (e.target.value && e.target.value !== SAVED_INK_OPTION) pickInk(i, e.target.value); }}
            isSearchable
            onSearch={searchInks}
            onAddNew={canAddInk ? (typed) => setQuickAdd({ type: "ink", idx: i, initialName: typed }) : undefined}
            addNewLabel="Add new ink / chemical"
            isLoading={optionsLoading}
            size="sm"
          >
            {savedLabel && <option value={itemId || SAVED_INK_OPTION}>{savedLabel}</option>}
            {inks.map((p) => <option key={p._id} value={String(p._id)}>{inkLabel(p)}</option>)}
          </CustomSelect>
        </FormControl>
      );
    }
    return (
      <Input
        minW="180px"
        placeholder="Item name"
        value={row.itemName || ""}
        isInvalid={!!err(i, "item")}
        onChange={(e) => setField(i, "itemName", e.target.value)}
      />
    );
  };

  const specInput = (row, i) => {
    if (row.itemType === "films") {
      return (
        <HStack spacing={1} minW="190px">
          <Select placeholder="Film type" value={row.filmType || ""} onChange={(e) => setField(i, "filmType", e.target.value)} w="110px">
            {[...filmTypes, ...(row.filmType && !filmTypes.includes(row.filmType) ? [row.filmType] : [])].map((t) => <option key={t} value={t}>{t}</option>)}
          </Select>
          <Input type="number" placeholder="Width" value={row.width || ""} onChange={(e) => setField(i, "width", e.target.value)} w="80px" />
        </HStack>
      );
    }
    if (row.itemType === "packing") {
      return <Input minW="140px" placeholder="Specification" value={row.specification || ""} onChange={(e) => setField(i, "specification", e.target.value)} />;
    }
    if (row.itemType === "other") {
      return <Input minW="140px" placeholder="Description" value={row.description || ""} onChange={(e) => setField(i, "description", e.target.value)} />;
    }
    const spec = itemSpecOf(row);
    return <Text fontSize="sm" color="fg.subtle" minW="120px">{spec || dash}</Text>;
  };

  // Units from the server (the spellings the stock keeps); the row's own unit stays listed
  const unitOptions = (row) => enumUnits(row.itemType, row.unit).map((u) => u.value);

  const columns = [
    {
      key: "type", label: "Type", required: true, width: "150px",
      edit: (row, i) => (
        <Select
          value={row.itemType}
          onChange={(e) => replaceRow(i, newItem(e.target.value, { quantity: row.quantity, remarks: row.remarks }))}
          minW="140px"
        >
          {itemTypeOptions.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </Select>
      ),
    },
    { key: "item", label: "Item", required: true, edit: (row, i) => (<Box>{itemInput(row, i)}{itemError(i)}</Box>) },
    { key: "spec", label: "Spec", edit: specInput },
    {
      key: "qty", label: "Qty", required: true, align: "right", width: "110px",
      edit: (row, i) => (
        <Box>
          <Input
            type="number"
            min={0}
            textAlign="right"
            w="100px"
            value={row.quantity ?? ""}
            isInvalid={!!err(i, "quantity")}
            onWheel={(e) => e.currentTarget.blur()}
            onChange={(e) => setField(i, "quantity", e.target.value)}
          />
          {/* Free · Coming · Projected of the item (without this MR), in the line's unit */}
          <ProjectedHint line={row} excludeMrId={mrId} px={2} pb={1} textAlign="right" />
        </Box>
      ),
    },
    {
      key: "unit", label: "Unit", required: true, width: "110px",
      edit: (row, i) => (
        <Select value={row.unit || ""} isInvalid={!!err(i, "unit")} onChange={(e) => setField(i, "unit", e.target.value)} w="100px">
          {!row.unit && <option value="">Unit</option>}
          {unitOptions(row).map((u) => <option key={u} value={u}>{u}</option>)}
        </Select>
      ),
    },
  ];

  const renderExpand = (row, i) => {
    const noMasterPaper = row.itemType === "paper" && !idOf(row.item);
    if (!noMasterPaper && row.itemType !== "ink") return null;
    return (
      // Only what the server keeps is edited here (a line's Remarks are not kept); nothing to edit: no pencil
      <HStack spacing={3} align="flex-end" flexWrap="wrap">
        {noMasterPaper && [
          ["paperType", "Paper type", "text", "160px"],
          ["length", "Length", "number", "90px"],
          ["width", "Width", "number", "90px"],
          ["gsm", "GSM", "number", "90px"],
        ].map(([field, label, type, w]) => (
          <Box key={field} w={w}>
            <Text fontSize="xs" color="fg.muted" mb="6px">{label}</Text>
            <Input type={type} value={row[field] || ""} onChange={(e) => setField(i, field, e.target.value)} />
          </Box>
        ))}
        {row.itemType === "ink" && [
          ["itemCode", "Item code", "120px"],
          ["specification", "Specification", "180px"],
        ].map(([field, label, w]) => (
          <Box key={field} w={w}>
            <Text fontSize="xs" color="fg.muted" mb="6px">{label}</Text>
            <Input value={row[field] || ""} onChange={(e) => setField(i, field, e.target.value)} />
          </Box>
        ))}
      </HStack>
    );
  };

  return (
    <>
      <ItemsGrid
        mode="edit"
        columns={columns}
        rows={items}
        rowKey={(r, i) => r._id || r._k || `new-${i}`}
        onAdd={() => onChange([...items, newItem(items[items.length - 1]?.itemType || "paper")])}
        onDelete={(indices) => onChange(items.filter((_, k) => !indices.includes(k)))}
        renderExpand={renderExpand}
        errorLine={errorLine}
        emptyText="No rows. Add the material you need."
      />
      {quickAdd?.type === "paper" && <PaperFormModal isOpen onClose={() => setQuickAdd(null)} onSuccess={onQuickAdded} />}
      {quickAdd?.type === "ink" && (
        <InkAndChemicalFormModal isOpen onClose={() => setQuickAdd(null)} onSuccess={onQuickAdded} initialName={quickAdd.initialName} />
      )}
    </>
  );
}

/** The one items grid of a Material Requisition: read (every state) or edit (draft / rejected / new) */
export default function MrItemsGrid({ mode, ...props }) {
  return mode === "edit" ? <MrItemsEdit {...props} /> : <MrItemsRead {...props} />;
}
