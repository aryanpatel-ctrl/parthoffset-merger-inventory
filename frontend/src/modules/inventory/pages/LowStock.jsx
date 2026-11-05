/**
 * Stock › Buying List (ERPNext "auto reorder" without the automatic submit, user decision 2026-10-26): the items whose
 * PROJECTED stock is at or below their reorder level, floor items jobs are short of (one row per item however many
 * jobs; decided 2026-11-05: a job's ink never goes to RFQ), and the reorder levels themselves.
 *
 *   projected = on hand + on order + in RFQ + requested − wanted by approved MRs
 *   (requested: what MRs still buy: advance MRs, and approved Job Card MRs' shortfall not held / ordered / in an RFQ)
 *   (MRs waiting for approval are shown, not subtracted; every figure's documents on hover)
 *
 * List standard (docs/ui-standard.md): the search, then one filter button per view with its count, kept in ?view=;
 * the first one ("To buy") is chosen when nothing is, and clicking the chosen one again shows all reorder levels.
 *   To buy             tick the items, adjust the suggested quantity, "Create MR (n items)": ONE draft advance-purchase
 *                      MR (purpose Reorder level) opens on the MR page in edit mode; the approval stays as for any MR
 *   All reorder levels add / edit / delete an item's level (one per item for the whole factory)
 * The sidebar link carries the number of low items; nobody is e-mailed (owner's choice).
 */
import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  Badge, Box, Button, Checkbox, Flex, HStack, Input, InputGroup, InputLeftElement, Link, Modal, ModalBody, ModalContent,
  ModalFooter, ModalHeader, ModalOverlay, Spinner, Table, Tbody, Td, Text, Th, Thead, Tooltip, Tr,
} from "@chakra-ui/react";
import { FiPlus, FiRefreshCw, FiSearch } from "react-icons/fi";
import { qk, useDocMutation, getErrorMessage } from "../../../api/query";
import { reorderService } from "../../../api/services/inventoryModule.service";
import { usePermission } from "../../../hooks/usePermission";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { formatNumber, formatQty } from "../../../shared/doc";
import { docUrlOf } from "../utils/docLifecycle";
import { itemTypeLabel } from "../utils/materialRequisition";
import ReorderRuleDialog from "../components/reorder/ReorderRuleDialog";
import { FigureWithDocs, ProjectedBreakdown } from "../components/reorder/ProjectedStock";
import { docLabel } from "../components/reorder/projectedQuery";

const VIEWS = [
  { key: "below", label: "To buy", count: "below" },
  { key: "all", label: "All reorder levels", count: "all" },
];
const unwrap = (res) => res?.data ?? null;
/** The item page of a rule's item (Stock Balance › item) */
const itemUrlOf = (r) => `/admin/inventory/stock/item/${r.itemType}/${encodeURIComponent(r.item ? String(r.item._id || r.item) : `~${r.itemName}`)}`;
const num = { sx: { fontVariantNumeric: "tabular-nums" } };

/** Item name (to its stock page) with type and unit, and the open MRs raised from here */
function ItemCell({ r }) {
  return (
    <Box minW="180px">
      <Link as={RouterLink} to={itemUrlOf(r)} fontWeight="medium" color="fg.default">{r.itemName}</Link>
      <Text fontSize="xs" color="fg.subtle">{[itemTypeLabel(r.itemType), r.itemCode, r.unit].filter(Boolean).join(" · ")}</Text>
      {(r.openReorderMrs || []).length > 0 && (
        <Text fontSize="xs" color="fg.subtle">
          Reorder MR:{" "}
          {r.openReorderMrs.map((m, i) => (
            <span key={m._id}>{i ? ", " : ""}<Link as={RouterLink} to={docUrlOf("mr", m._id)} textDecoration="underline">{m.number}</Link></span>
          ))}
        </Text>
      )}
    </Box>
  );
}

/** Projected (bold; red at or below the level) with the whole breakdown on hover */
function ProjectedValue({ r }) {
  const p = r.projected || {};
  const low = r.isLow;
  return (
    <Tooltip hasArrow placement="left" label={<ProjectedBreakdown p={p} unit={r.unit} />}>
      <Text as="span" fontWeight="semibold" color={low ? "indicator.red.fg" : "fg.default"} cursor="help" borderBottom="1px dotted" borderColor="currentColor" data-testid="projected-value" {...num}>
        {formatNumber(p.projected) || "0"}
      </Text>
    </Tooltip>
  );
}

export default function LowStock() {
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const { showSuccess, showError } = useCustomToast();
  const canEdit = hasPermission("inventoryStock_update");
  const canCreateMr = hasPermission("materialRequisition_create");
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "all" ? "all" : "below";
  const search = params.get("search") || "";
  const [typed, setTyped] = useState(search);
  useEffect(() => setTyped(search), [search]);
  // The search goes into the URL after a short pause (Back keeps it, like every list)
  useEffect(() => {
    if (typed === search) return undefined;
    const t = setTimeout(() => setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (typed.trim()) next.set("search", typed.trim()); else next.delete("search");
      return next;
    }, { replace: true }), 350);
    return () => clearTimeout(t);
  }, [typed]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeView = (key) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    // Always written: clicking the chosen view again shows everything (here: all reorder levels)
    next.set("view", key === view ? "all" : key);
    return next;
  }, { replace: true });

  const lowQuery = useQuery({
    queryKey: qk.inventory.reorder.extra("low", { search }),
    queryFn: async ({ signal }) => unwrap(await reorderService.getLow({ search }, { signal })),
    enabled: view === "below",
  });
  const rulesQuery = useQuery({
    queryKey: qk.inventory.reorder.extra("rules", { search }),
    queryFn: async ({ signal }) => unwrap(await reorderService.getRules({ search }, { signal })),
    enabled: view === "all",
  });
  const query = view === "below" ? lowQuery : rulesQuery;
  const rows = useMemo(() => query.data?.data || [], [query.data]);
  const counts = query.data?.counts;

  // To buy: ticked items and the quantity to buy of each (the suggestion until changed)
  const [ticked, setTicked] = useState(() => new Set());
  const [qty, setQty] = useState({});
  const toggle = (id) => setTicked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const tickedRows = rows.filter((r) => ticked.has(String(r._id)));
  const qtyOf = (r) => (qty[String(r._id)] !== undefined ? qty[String(r._id)] : String(r.suggestedQty));
  const badQty = tickedRows.find((r) => !(Number(qtyOf(r)) > 0));
  useEffect(() => {
    // Rows gone from the list (no longer low, deleted) are not kept ticked
    setTicked((prev) => new Set([...prev].filter((id) => rows.some((r) => String(r._id) === id))));
  }, [rows]);

  const { run: createMr } = useDocMutation((body) => reorderService.createMr(body), { invalidate: "reorder" });
  const [creating, setCreating] = useState(false);
  const handleCreateMr = async () => {
    setCreating(true);
    try {
      const res = await createMr({ lines: tickedRows.map((r) => ({ ...(r.fromJobs ? { itemId: r.item } : { ruleId: String(r._id) }), quantity: Number(qtyOf(r)) })) });
      const mr = res?.data;
      showSuccess("Draft MR made", `${mr?.requisitionNo || "The MR"}: check it and submit it for approval.`);
      setTicked(new Set());
      setQty({});
      if (mr?._id) navigate(`${docUrlOf("mr", mr._id)}?edit=1`);
    } catch (error) {
      showError("MR not made", getErrorMessage(error, "Could not make the MR"));
    } finally {
      setCreating(false);
    }
  };

  // All reorder levels: add / edit / delete
  const [dialog, setDialog] = useState(null); // { rule } | { rule: null }
  const [deleting, setDeleting] = useState(null);
  const { run: saveRule } = useDocMutation((id, body) => (id ? reorderService.updateRule(id, body) : reorderService.createRule(body)), { invalidate: "reorder" });
  const { run: deleteRule } = useDocMutation((id) => reorderService.deleteRule(id), { invalidate: "reorder" });
  const onSaveRule = async (body) => {
    const res = await saveRule(dialog?.rule?._id ? String(dialog.rule._id) : null, body);
    showSuccess("Saved", res?.message || "Reorder level saved");
  };
  const confirmDelete = async () => {
    try {
      await deleteRule(String(deleting._id));
      showSuccess("Removed", `${deleting.itemName} has no reorder level any more`);
      setDeleting(null);
    } catch (error) {
      showError("Not removed", getErrorMessage(error, "Could not remove the reorder level"));
    }
  };

  const allTicked = rows.length > 0 && ticked.size === rows.length;
  const belowHead = (
    <Tr>
      <Th w="32px" px={2}>
        <Checkbox aria-label="Tick every item" isChecked={allTicked} isIndeterminate={ticked.size > 0 && !allTicked} onChange={() => setTicked(allTicked ? new Set() : new Set(rows.map((r) => String(r._id))))} />
      </Th>
      <Th>Item</Th>
      <Th isNumeric>On hand</Th>
      <Th isNumeric>On order</Th>
      <Th isNumeric>In RFQ</Th>
      <Th isNumeric>Requested</Th>
      <Th isNumeric>Wanted by approved MRs</Th>
      <Th isNumeric>Waiting approval</Th>
      <Th isNumeric>Projected</Th>
      <Th isNumeric>Reorder level</Th>
      <Th isNumeric>Suggested qty</Th>
      <Th isNumeric>Lead time</Th>
    </Tr>
  );
  const belowRow = (r) => {
    const p = r.projected || {};
    const id = String(r._id);
    return (
      <Tr key={id} data-testid="low-stock-row">
        <Td px={2}><Checkbox aria-label={`Tick ${r.itemName}`} isChecked={ticked.has(id)} onChange={() => toggle(id)} /></Td>
        <Td><ItemCell r={r} /></Td>
        {/* On hand (usable), as Projected counts it: on hand + on order + in RFQ + requested − wanted = projected. What
            approved MRs hold of it is counted under "Wanted by approved MRs", so the free part is only in the note */}
        <Td isNumeric><FigureWithDocs value={p.onHand} unit={r.unit} docs={p.docs?.held} note={`Free now ${formatQty(p.freeNow || 0, r.unit) || 0}; held for MRs ${formatQty(p.heldForMrs || 0, r.unit) || 0}:`} /></Td>
        <Td isNumeric><FigureWithDocs value={p.onOrder} unit={r.unit} docs={p.docs?.onOrder} /></Td>
        <Td isNumeric><FigureWithDocs value={p.inRfq} unit={r.unit} docs={p.docs?.inRfq} /></Td>
        <Td isNumeric>
          <FigureWithDocs value={p.requested} unit={r.unit} docs={p.docs?.requested} />
          {(p.docs?.requested || []).length > 0 && (
            <Text fontSize="xs" color="fg.subtle" whiteSpace="nowrap">
              {p.docs.requested.map((d, i) => <span key={d._id}>{i ? ", " : ""}<Link as={RouterLink} to={docUrlOf("mr", d._id)}>{docLabel(d)}</Link></span>)}
            </Text>
          )}
        </Td>
        <Td isNumeric><FigureWithDocs value={p.wantedByApproved} unit={r.unit} docs={p.docs?.wanted} /></Td>
        <Td isNumeric><FigureWithDocs value={p.waitingApproval} unit={r.unit} docs={p.docs?.waiting} note="Shown only: not subtracted until approved" color="fg.subtle" /></Td>
        <Td isNumeric><ProjectedValue r={r} /></Td>
        <Td isNumeric {...num}>{r.fromJobs ? <Text as="span" color="fg.subtle" fontSize="xs" data-testid="short-for-jobs">Short for jobs</Text> : formatNumber(r.reorderLevel)}</Td>
        <Td isNumeric>
          <Input
            size="xs"
            type="number"
            min={0}
            w="96px"
            textAlign="right"
            aria-label={`Quantity ${r.itemName}`}
            value={qtyOf(r)}
            isInvalid={ticked.has(id) && !(Number(qtyOf(r)) > 0)}
            onWheel={(e) => e.currentTarget.blur()}
            onChange={(e) => setQty((prev) => ({ ...prev, [id]: e.target.value }))}
          />
        </Td>
        <Td isNumeric whiteSpace="nowrap">{r.leadTimeDays} d</Td>
      </Tr>
    );
  };
  const allHead = (
    <Tr>
      <Th>Item</Th>
      <Th isNumeric>Reorder level</Th>
      <Th isNumeric>Reorder qty</Th>
      <Th isNumeric>Lead time</Th>
      <Th isNumeric>Projected</Th>
      <Th>State</Th>
      {canEdit && <Th />}
    </Tr>
  );
  const allRow = (r) => (
    <Tr key={String(r._id)} data-testid="reorder-rule-row">
      <Td><ItemCell r={r} /></Td>
      <Td isNumeric {...num}>{formatQty(r.reorderLevel, r.unit)}</Td>
      <Td isNumeric {...num}>{formatQty(r.reorderQty, r.unit)}</Td>
      <Td isNumeric whiteSpace="nowrap">{r.leadTimeDays} d</Td>
      <Td isNumeric><ProjectedValue r={r} /></Td>
      <Td>
        <Badge colorScheme={r.isLow ? "red" : "green"} variant="subtle" textTransform="none" fontWeight="normal" borderRadius="full" px={2}>
          {r.isLow ? "Below level" : "Enough"}
        </Badge>
      </Td>
      {canEdit && (
        <Td textAlign="right" whiteSpace="nowrap">
          <Button size="xs" variant="ghost" onClick={() => setDialog({ rule: r })} aria-label={`Edit ${r.itemName}`}>Edit</Button>
          <Button size="xs" variant="ghost" colorScheme="red" onClick={() => setDeleting(r)} aria-label={`Delete ${r.itemName}`}>Delete</Button>
        </Td>
      )}
    </Tr>
  );

  const emptyText = view === "below"
    ? (counts?.all ? "Nothing to buy: no item is short for a job or at or below its reorder level." : "Nothing to buy: no item is short for a job, and no reorder levels yet (add them under All reorder levels).")
    : search ? "No reorder level matches the search." : "No reorder levels yet.";

  return (
    <Box p={4}>
      <Flex justify="space-between" align="flex-start" mb={3} wrap="wrap" gap={2}>
        <Box>
          <Text as="h1" fontSize="lg" fontWeight="medium" color="fg.heading">Buying List</Text>
          <Text fontSize="xs" color="fg.subtle" maxW="760px">
            Floor items jobs are short of, one row per item however many jobs, and items whose projected stock (on hand + on order + in RFQ + requested − wanted by approved MRs) is at or below their reorder level. Requested is what MRs will still buy: advance MRs, and the shortfall of approved MRs, so nothing is bought twice. Tick items to make one draft MR; it goes for approval like any MR.
          </Text>
        </Box>
        <HStack spacing={2}>
          <Tooltip label="Reload">
            <Button size="sm" variant="outline" aria-label="Reload" onClick={() => query.refetch()} isLoading={query.isFetching && !query.isLoading}><FiRefreshCw /></Button>
          </Tooltip>
          {view === "all" && canEdit && (
            <Button size="sm" colorScheme="blue" leftIcon={<FiPlus />} onClick={() => setDialog({ rule: null })}>Add reorder level</Button>
          )}
          {view === "below" && canCreateMr && (
            <Tooltip label={badQty ? `${badQty.itemName}: enter a quantity above 0` : !tickedRows.length ? "Tick the items to buy" : undefined} isDisabled={!badQty && tickedRows.length > 0}>
              <Button size="sm" colorScheme="blue" onClick={handleCreateMr} isLoading={creating} isDisabled={!tickedRows.length || !!badQty}>
                Create MR ({tickedRows.length} item{tickedRows.length === 1 ? "" : "s"})
              </Button>
            </Tooltip>
          )}
        </HStack>
      </Flex>

      {/* Filter area: the search, then one button per view with its count (the chosen one solid) */}
      <HStack spacing={3} mb={3} flexWrap="wrap" rowGap={2}>
        <InputGroup size="sm" maxW="260px">
          <InputLeftElement pointerEvents="none"><FiSearch /></InputLeftElement>
          <Input placeholder="Search item or code" value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Search" />
        </InputGroup>
        <HStack spacing={1.5} role="group" aria-label="Buying List views" flexWrap="wrap" rowGap={1.5}>
          {VIEWS.map((v) => (
            <Button key={v.key} size="xs" colorScheme="blue" variant={view === v.key ? "solid" : "outline"} aria-pressed={view === v.key} onClick={() => changeView(v.key)}>
              {v.label}{counts ? ` (${counts[v.count] ?? 0})` : ""}
            </Button>
          ))}
        </HStack>
      </HStack>

      {query.isError && <Text color="indicator.red.fg" fontSize="sm" mb={3}>{getErrorMessage(query.error, "Could not load the reorder levels")}</Text>}
      <Box border="1px solid" borderColor="border.default" borderRadius="lg" overflowX="auto">
        <Table size="sm" variant="simple" sx={{ th: { textTransform: "none", letterSpacing: "normal", fontWeight: "normal", color: "fg.subtle", bg: "bg.muted", whiteSpace: "nowrap" } }}>
          <Thead>{view === "below" ? belowHead : allHead}</Thead>
          <Tbody>
            {query.isLoading && (
              <Tr><Td colSpan={12}><Flex justify="center" py={6}><Spinner size="sm" color="fg.subtle" /></Flex></Td></Tr>
            )}
            {!query.isLoading && rows.length === 0 && (
              <Tr><Td colSpan={12}><Text fontSize="sm" color="fg.subtle" py={4} textAlign="center">{emptyText}</Text></Td></Tr>
            )}
            {rows.map((r) => (view === "below" ? belowRow(r) : allRow(r)))}
          </Tbody>
        </Table>
      </Box>
      {view === "below" && rows.length > 0 && (
        <Text fontSize="xs" color="fg.subtle" mt={2}>
          Suggested qty: the reorder quantity; when the projected stock plus it would still be at or below the level, the shortfall to the level is added (whole units rounded up). Figures are in each item&apos;s stock unit; hover one for its documents.
        </Text>
      )}

      <ReorderRuleDialog isOpen={!!dialog} rule={dialog?.rule || null} onClose={() => setDialog(null)} onSave={onSaveRule} />
      <Modal isOpen={!!deleting} onClose={() => setDeleting(null)} size="sm">
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Remove the reorder level of {deleting?.itemName}?</ModalHeader>
          <ModalBody><Text fontSize="sm">The item is no longer watched on the Buying List. Its MRs and stock are not changed.</Text></ModalBody>
          <ModalFooter>
            <HStack spacing={2}>
              <Button size="sm" variant="ghost" onClick={() => setDeleting(null)}>Keep</Button>
              <Button size="sm" colorScheme="red" onClick={confirmDelete}>Remove</Button>
            </HStack>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
