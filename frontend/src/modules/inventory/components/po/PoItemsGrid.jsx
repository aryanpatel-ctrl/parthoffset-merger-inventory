import { Box, Input, Select, Text, Tooltip } from "@chakra-ui/react";
import { ItemsGrid, formatDate, formatMoney, formatNumber, formatQty, formatRate } from "../../../../shared/doc";
import { inStockWords } from "../../../../shared/doc/format";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import useInventoryEnums from "../../hooks/useInventoryEnums";
import { floorOf, inkDisplayName, paperDisplayName } from "./poForm";

const dash = "—";
const idOf = (v) => String((v && typeof v === "object" ? v._id : v) || "");
const Muted = ({ children }) => <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">{children}</Text>;
// Read-only text inside an edit row (a field that cannot change on this PO), padded like the inputs
const Fixed = ({ children, align }) => <Text fontSize="sm" color="fg.muted" px={3} textAlign={align}>{children || dash}</Text>;

/** "Due 12 Nov 2026 (2)" / "2 dates" / "Schedule…": opens the line's delivery schedule */
function ScheduleLink({ line, onOpen, editing }) {
  const count = (line.deliverySchedule || []).length;
  if (!editing && !count) return dash;
  const label = editing
    ? (count ? `${count} date${count > 1 ? "s" : ""}` : "Schedule…")
    : `${line.nextDue ? `Due ${formatDate(line.nextDue)}` : "Schedule"} (${count})`;
  return (
    <Text as="button" type="button" fontSize="sm" color="brand.500" textDecoration="underline" px={editing ? 3 : 0} whiteSpace="nowrap" onClick={onOpen}>
      {label}
    </Text>
  );
}

/**
 * Lines of a Purchase Order (UI standard §3.6): the same columns in read and edit, so the page looks the same
 * when it switches. Read shows the saved line (received, line status, amounts as saved); edit follows the PO's
 * rules (flags from usePoEditor): lines fixed by an MR / quotation keep their item and unit, rate and GST are
 * locked to an accepted quotation, a revised line shows its floor (received + closed short).
 *
 * @param {"read"|"edit"} mode
 * @param {Array} items - the saved lines (read) or the form lines (edit)
 * @param {Object} amounts - edit: totals.items from calculatePoTotals (row i = line i)
 * @param {Function} onSchedule - (index) opens the delivery schedule of a line
 * @param {Object} editor - usePoEditor() (edit only)
 */
export default function PoItemsGrid({ mode = "read", items = [], amounts = [], onSchedule, editor = null, errorLine }) {
  const { labelOf, options, unitOptions, gstOptions } = useInventoryEnums();
  const editing = mode === "edit" && !!editor;
  const flags = editor?.flags || {};
  const rowErrors = editor?.errors?.rows || {};
  const err = (i, field) => !!rowErrors[i]?.[field];
  const anyReceived = items.some((l) => (Number(l.receivedQty) || 0) > 0 || (Number(l.shortClosedQty) || 0) > 0);

  // ---------------------------------------------------------------- edit cells
  const set = (i, patch) => editor.setLine(i, patch);
  const typeCell = (l, i) => (flags.linesFixed ? <Fixed>{labelOf("itemTypes", l.itemType)}</Fixed> : (
    <Select aria-label="Type" value={l.itemType || ""} isInvalid={err(i, "itemType")} onChange={(e) => editor.setLineType(i, e.target.value)} minW="100px">
      <option value="">Type</option>
      {options("itemTypes").map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
    </Select>
  ));
  const itemCell = (l, i) => {
    if (flags.linesFixed) return <Fixed>{l.itemName}</Fixed>;
    if (l.itemType === "paper" || l.itemType === "ink") {
      const isPaper = l.itemType === "paper";
      const list = isPaper ? editor.items.papers : editor.items.inks;
      const value = idOf(l.item);
      return (
        <Box minW="220px">
          <CustomSelect
            placeholder={isPaper ? "Select paper" : "Select ink / chemical"}
            value={value}
            onChange={(e) => e.target.value && editor.pickItem(i, e.target.value)}
            isSearchable
            onSearch={isPaper ? editor.items.searchPapers : editor.items.searchInks}
            isLoading={isPaper ? editor.items.paperLoading : editor.items.inkLoading}
            size="sm"
          >
            {/* The line's item even when it is not among the loaded / found ones */}
            {value && !list.some((r) => String(r._id) === value) && <option value={value}>{l.itemName || "Selected item"}</option>}
            {list.map((r) => <option key={r._id} value={String(r._id)}>{isPaper ? paperDisplayName(r) : inkDisplayName(r)}</option>)}
          </CustomSelect>
        </Box>
      );
    }
    return <Input aria-label="Item" placeholder="Item name" minW="150px" value={l.itemName || ""} isInvalid={err(i, "itemName")} onChange={(e) => set(i, { itemName: e.target.value })} />;
  };
  const specCell = (l, i) => (flags.linesFixed ? <Fixed>{l.specification}</Fixed> : (
    <Input aria-label="Spec" placeholder="Spec" minW="90px" value={l.specification || ""} onChange={(e) => set(i, { specification: e.target.value })} />
  ));
  const qtyCell = (l, i) => {
    const floor = floorOf(l);
    return (
      <Box>
        <Input
          aria-label="Qty" type="number" min={0} textAlign="right" w="90px" value={l.quantity ?? ""} isInvalid={err(i, "quantity")}
          title={flags.fromQuote && l.quotedQty ? `Quoted: ${l.quotedQty} (cannot order more)` : undefined}
          onWheel={(e) => e.currentTarget.blur()} onChange={(e) => set(i, { quantity: e.target.value })}
        />
        {inStockWords(l) && <Box px={3}><Muted>{inStockWords(l)}</Muted></Box>}
        {flags.fromQuote && Number(l.quotedQty) > 0 && <Box px={3}><Muted>max {formatNumber(l.quotedQty)} quoted</Muted></Box>}
        {flags.revisionOpen && floor > 0 && (
          <Box px={3}>
            <Text fontSize="xs" whiteSpace="nowrap" color={Number(l.quantity) < floor ? "red.500" : "fg.subtle"}>
              {[l.receivedQty > 0 ? `${formatNumber(l.receivedQty)} received` : "", l.shortClosedQty > 0 ? `${formatNumber(l.shortClosedQty)} closed short` : ""].filter(Boolean).join(", ")} · min {formatNumber(floor)}
            </Text>
          </Box>
        )}
      </Box>
    );
  };
  const unitCell = (l, i) => (flags.linesFixed ? <Fixed>{l.unit}</Fixed> : (
    <Select aria-label="Unit" value={l.unit || ""} isInvalid={err(i, "unit")} onChange={(e) => set(i, { unit: e.target.value })} minW="90px">
      {unitOptions(l.itemType || "other", l.unit).map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
    </Select>
  ));
  const rateCell = (l, i) => {
    const contractLines = !flags.lockedByQuote ? editor.items.contractLinesFor(l) : [];
    return (
      <Box>
        {flags.lockedByQuote ? <Fixed align="right">{formatRate(l.unitPrice || l.rate)}</Fixed> : (
          <Input
            aria-label="Rate" type="number" min={0} textAlign="right" w="95px" value={l.unitPrice ?? ""} isInvalid={err(i, "unitPrice")}
            onWheel={(e) => e.currentTarget.blur()} onChange={(e) => set(i, { unitPrice: e.target.value })}
          />
        )}
        {/* Rate contract (#27): the line takes the contract rate; the server checks validity and quantity left */}
        {contractLines.length > 0 && (
          <Select
            aria-label="Rate contract" size="xs" mt={0.5} value={l.rateContractLineId || ""}
            onChange={(e) => {
              const hit = contractLines.find((x) => String(x.line._id) === e.target.value);
              set(i, { rateContract: hit ? hit.contract._id : null, rateContractLineId: hit ? hit.line._id : null, ...(hit ? { unitPrice: hit.line.rate } : {}) });
            }}
          >
            <option value="">No contract</option>
            {contractLines.map((x) => <option key={x.line._id} value={x.line._id}>{x.contract.contractNumber} {formatRate(x.line.rate)}{x.line.balanceQty != null ? ` (${x.line.balanceQty} left)` : ""}</option>)}
          </Select>
        )}
        {/* Last purchase rate: the newest PO for this item (no GST), per this line's unit (MR prefill) */}
        {l.lastPurchase && (
          <Tooltip hasArrow label={`Last purchase rate: ${formatRate(l.lastPurchase.rate)} per ${l.lastPurchase.unit} · ${l.lastPurchase.poNumber}${l.lastPurchase.supplierName ? ` · ${l.lastPurchase.supplierName}` : ""}${l.lastPurchase.date ? ` · ${formatDate(l.lastPurchase.date)}` : ""}`}>
            <Box px={3}><Muted>Last {formatRate(l.lastPurchase.rate)}/{l.lastPurchase.unit} · {l.lastPurchase.poNumber}</Muted></Box>
          </Tooltip>
        )}
      </Box>
    );
  };
  const gstCell = (l, i) => {
    const current = l.taxPercent ?? l.gstPercent;
    return (
      <Box>
        {flags.lockedByQuote ? <Fixed align="right">{`${current ?? 0}%`}</Fixed> : (
          <Select aria-label="GST" value={String(current ?? "")} onChange={(e) => set(i, { taxPercent: e.target.value })} w="90px">
            {gstOptions(current).map((r) => <option key={r.value} value={String(r.value)}>{r.label}</option>)}
          </Select>
        )}
        <Box px={3} textAlign="right"><Muted>{formatMoney(amounts[i]?.gst)}</Muted></Box>
      </Box>
    );
  };

  // ---------------------------------------------------------------- columns (same order in read and edit)
  const columns = [
    { key: "type", label: "Type", required: true, render: (l) => labelOf("itemTypes", l.itemType) || dash, edit: typeCell },
    { key: "item", label: "Item", required: true, minW: "180px", render: (l) => (
      <Box>
        <Text fontSize="sm" color="fg.default">{l.itemName || dash}</Text>
        {l.rateContract && <Muted>rate contract</Muted>}
        {!l.jobCancelled && l.forJobs?.length > 0 && <Muted>{`For ${l.forJobs.map((j) => (l.forJobs.length > 1 ? `${j.job} (${j.quantity})` : j.job)).join(", ")}`}</Muted>}
        {l.jobCancelled && <Text fontSize="xs" color="red.600">{`Its job ${l.jobCancelled.job || l.jobCancelled.mr || ""} is cancelled`.replace("  ", " ")}</Text>}
      </Box>
    ), edit: itemCell },
    { key: "spec", label: "Spec", minW: "130px", render: (l) => l.specification || dash, edit: specCell },
    { key: "hsn", label: "HSN", render: (l) => l.hsnCode || dash, edit: (l, i) => (
      <Input aria-label="HSN" placeholder="HSN" w="80px" value={l.hsnCode || ""} onChange={(e) => set(i, { hsnCode: e.target.value })} />
    ) },
    // Lines ordered for an MR (picked on this edit): what the MR asked and what was still to order
    { key: "mrQty", label: "MR qty", align: "right", hidden: !editing || !items.some((l) => l.mrOriginalQty), render: () => null, edit: (l) => <Fixed align="right">{formatNumber(l.mrOriginalQty)}</Fixed> },
    { key: "mrPending", label: "To order", align: "right", hidden: !editing || !items.some((l) => l.mrPendingQty), render: () => null, edit: (l) => <Fixed align="right">{formatNumber(l.mrPendingQty)}</Fixed> },
    { key: "qty", label: "Qty", required: true, align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{formatNumber(l.quantity) || dash}</Text>
        {inStockWords(l) && <Muted>{inStockWords(l)}</Muted>}
      </Box>
    ), edit: qtyCell },
    { key: "unit", label: "Unit", required: true, render: (l) => l.unit || dash, edit: unitCell },
    { key: "received", label: "Received", align: "right", hidden: editing && !anyReceived, render: (l) => (
      <Box>
        <Text fontSize="sm" whiteSpace="nowrap">{l.receivedQty ? formatQty(l.receivedQty, l.unit) : "0"}</Text>
        {l.shortClosedQty > 0 && <Muted>{formatQty(l.shortClosedQty, l.unit)} closed short</Muted>}
      </Box>
    ), edit: (l) => <Fixed align="right">{formatNumber(l.receivedQty || 0)}</Fixed> },
    { key: "status", label: "Line status", hidden: editing, render: (l) => labelOf("statuses.poLine", l.lineStatus || "open") },
    // ERPNext's Required By (schedule_date) per line (report 2026-12-01 item 18): empty takes the PO's; the PO's own date
    // is the earliest line's. An old delivery schedule (if any) still opens from it
    { key: "delivery", label: "Required By", render: (l, i) => (
      <Box>
        <Text fontSize="sm" whiteSpace="nowrap">{l.deliveryDate ? formatDate(l.deliveryDate) : dash}</Text>
        {(l.deliverySchedule || []).length > 0 && <ScheduleLink line={l} onOpen={() => onSchedule?.(i)} />}
      </Box>
    ), edit: (l, i) => (
      <Input type="date" aria-label={`Required by, line ${i + 1}`} w="140px" value={l.deliveryDate ? String(l.deliveryDate).slice(0, 10) : ""}
        min={new Date().toLocaleDateString("en-CA")} onChange={(e) => set(i, { deliveryDate: e.target.value || null })} />
    ) },
    { key: "rate", label: "Rate", required: true, align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{formatRate(l.rate)}</Text>
        {l.discountPercent > 0 && <Muted>−{l.discountPercent}%</Muted>}
      </Box>
    ), edit: rateCell },
    { key: "gst", label: "GST %", align: "right", render: (l) => (
      <Box>
        <Text fontSize="sm">{`${l.gstPercent ?? 0}%`}</Text>
        <Muted>{formatMoney((Number(l.cgstAmount) || 0) + (Number(l.sgstAmount) || 0) + (Number(l.igstAmount) || 0))}</Muted>
      </Box>
    ), edit: gstCell },
    // Before GST, so the lines add up to the subtotal (ERPNext); GST and charges are in the totals below
    { key: "amount", label: "Amount", align: "right", render: (l) => formatMoney(l.taxableAmount ?? (Number(l.quantity) || 0) * (Number(l.rate) || 0)),
      edit: (l, i) => <Fixed align="right">{formatMoney(amounts[i]?.taxableAmount)}</Fixed> },
  ];

  // Lines from an RFQ / MR are never added, but a draft that never reached the supplier may drop some (user request
  // 2026-10-24): an RFQ line's award is selected again on the RFQ, an MR line stays to buy on the MR
  const canDropLines = editing && (!flags.linesFixed || (flags.revisionNo === 0 && items.length > 1));

  return (
    <ItemsGrid
      mode={editing ? "edit" : "read"}
      columns={columns}
      rows={items}
      rowKey={(r, i) => r._id || `new-${i}`}
      onAdd={editing && !flags.linesFixed ? editor.addLine : undefined}
      onDelete={canDropLines ? (indices) => {
        const left = items.filter((_, k) => !indices.includes(k));
        // Lines from an RFQ / MR: a never-sent draft may drop some (they stay to buy), never all (delete the draft)
        if (flags.linesFixed && !left.length) return;
        editor.changeItems(left);
      } : undefined}
      addLabel="Add item"
      errorLine={errorLine}
      emptyText="No lines"
    />
  );
}
