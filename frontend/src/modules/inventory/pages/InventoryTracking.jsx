import { useState, useEffect } from "react";
import { Helmet } from "react-helmet";
import { useQuery } from "@tanstack/react-query";
import {
  Box,
  Badge,
  Button,
  HStack,
  Input,
  Text,
  Tabs,
  TabList,
  Tab,
  Select,
  Switch,
  FormControl,
  FormLabel,
  Tooltip,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
} from "@chakra-ui/react";
import {
  FiPackage,
  FiAlertTriangle,
  FiDollarSign,
  FiXCircle,
} from "react-icons/fi";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { inventoryStockService, inventoryReportsService } from "../../../api/services/inventoryModule.service";
import { qk, getErrorMessage } from "../../../api/query";
import { formatDateForDisplay, getTodayForInput } from "../../../utils/dateHelpers";
import { usePermission } from "../../../hooks/usePermission";
import { KPIGrid } from "../../inventory/components";
import useInventoryEnums from "../../inventory/hooks/useInventoryEnums";
import { formatMoney, formatNumber, formatQty, formatRate, formatDateTime, timeAgo } from "../../../shared/doc/format";
import { STOCK_SECTIONS } from "../../inventory/stockSections";
import FloorMapDialog from "../pallets/FloorMapDialog";
import { Racks } from "../pallets/PalletRacks";
import { ItemGroupFilter } from "../../master/components/ItemMasterFields";

const TYPE_COLORS = { paper: "blue", ink: "purple", films: "cyan", packing: "orange", other: "gray" };
// "chemical" is the old value: it shares the Ink & Chemicals master now
const typeKeyOf = (type) => (String(type || "").toLowerCase() === "chemical" ? "ink" : String(type || "").toLowerCase());

// Item status (worked out on the server from usable stock against the min / max set on its bins)
const ITEM_STATUS = {
  in_stock: { label: "In stock", color: "green" },
  low_stock: { label: "Low stock", color: "red" },
  overstocked: { label: "Overstocked", color: "blue" },
  not_usable: { label: "Only in quarantine", color: "purple" },
  only_in_store: { label: "Only in store", color: "orange" },
  only_on_floor: { label: "Only on floor", color: "orange" },
  out_of_stock: { label: "Out of stock", color: "red" },
};
/**
 * Stock Balance "as on" a past day: the stock at the end of that day, worked out from the stock ledger
 * (reports/stock-summary with asOf, one row per item). Quantities include every bin the item was in then. Free stock
 * only, as the live table counts it (freeOnly: no job's or order's stock, nothing waiting in quality inspection).
 */
const AsOfTable = ({ asOf, itemType, section, labelOf }) => {
  const onFloor = section === "floor";
  const params = { groupBy: "item", asOf, section, freeOnly: 1, limit: 100, ...(itemType ? { itemType } : {}) };
  const report = useQuery({
    queryKey: [...qk.inventory.stock.all, "summary-as-of", params],
    queryFn: async () => (await inventoryReportsService.getStockSummary(params))?.data ?? null,
  });
  const rows = report.data?.data || [];
  const summary = report.data?.summary || {};
  return (
    <Box overflowX="auto">
      <Text fontSize="xs" color="gray.500" mb={2}>
        Stock at the end of {formatDateForDisplay(asOf)}, from the stock ledger (each movement at the rate it was posted at). Total{" "}
        <b>{formatMoney(summary.totalValue || 0)}</b> in {summary.totalItems || 0} lot{summary.totalItems === 1 ? "" : "s"}. Reservations and status are only shown for now.
      </Text>
      {report.isError && <Text color="red.600" fontSize="sm" mb={2}>{getErrorMessage(report.error, "Could not load the stock on that date")}</Text>}
      <Table size="sm" variant="simple">
        <Thead>
          <Tr><Th>Item</Th><Th>Type</Th><Th isNumeric>Quantity</Th>{!onFloor && <Th isNumeric>Value</Th>}<Th>Bins then</Th></Tr>
        </Thead>
        <Tbody>
          {!report.isLoading && rows.length === 0 && (
            <Tr><Td colSpan={onFloor ? 4 : 5}><Text fontSize="sm" color="gray.500" py={4} textAlign="center">No stock on {formatDateForDisplay(asOf)}.</Text></Td></Tr>
          )}
          {rows.map((r) => (
            <Tr key={r.itemId || `${r.itemType}|${r.itemName}`}>
              <Td><Text fontWeight="medium">{r.itemName}</Text>{r.specification && <Text fontSize="xs" color="gray.500">{r.specification}</Text>}{r.itemCode && <Text fontSize="xs" color="gray.500">{r.itemCode}</Text>}</Td>
              <Td>{labelOf("itemTypes", typeKeyOf(r.itemType)) || r.itemType}</Td>
              <Td isNumeric>
                <Text>{formatQty(r.totalQuantity || 0, r.unit) || "0"}</Text>
                {r.batches > 1 && <Text fontSize="xs" color="gray.500">{r.batches} lots</Text>}
              </Td>
              {!onFloor && <Td isNumeric><Text>{formatMoney(r.totalValue || 0)}</Text><Text fontSize="xs" color="gray.500">avg {formatRate(r.avgRate)}</Text></Td>}
              <Td><Text fontSize="sm">{(r.locations || []).join(", ") || "—"}</Text></Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
};

const StatusBadge = ({ status }) => {
  const { label, color } = ITEM_STATUS[status] || ITEM_STATUS.in_stock;
  return <Badge colorScheme={color} variant="subtle" textTransform="none" fontWeight="medium" px={2} borderRadius="md" whiteSpace="normal" maxW="96px" lineHeight="1.3">{label}</Badge>;
};

// Reserved for jobs: approved Job Card MRs hold stock (oldest approval first), worked out from the documents
const ReservedCell = ({ row }) => {
  const reserved = Number(row.reserved) || 0;
  if (reserved <= 0) return <Text as="span" color="gray.400">—</Text>;
  const jobs = [...new Set((row.reservedFor || []).map((h) => h.jobCardNo || h.requisitionNo))];
  return (
    <Tooltip hasArrow label={(row.reservedFor || []).map((h) => `${h.jobCardNo ? `${h.jobCardNo} · ` : ""}${h.requisitionNo}: ${formatNumber(h.reserved)}`).join("  |  ")} isDisabled={!jobs.length}>
      <Box>
        <Text as="span" color="orange.600" fontWeight="medium">{formatNumber(reserved)}</Text>
        {jobs.length > 0 && <Text fontSize="xs" color="gray.500">for {jobs.length > 2 ? `${jobs.length} jobs` : jobs.join(", ")}</Text>}
      </Box>
    </Tooltip>
  );
};

export default function InventoryTracking() {
  const { options, labelOf } = useInventoryEnums();
  const itemTypes = options("itemTypes");

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [activeTab, setActiveTab] = useState(0);
  // Store Inventory or Floor Inventory: each shows what stands there, its value and what it holds for jobs
  const [sectionTab, setSectionTab] = useState(0);
  const section = STOCK_SECTIONS[sectionTab].value;
  const onFloor = section === "floor";
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [itemGroup, setItemGroup] = useState("");
  // Rows that hold nothing (emptied bins, cleared quarantine) are hidden unless asked for
  const [showZero, setShowZero] = useState(false);
  const [summary, setSummary] = useState(null);
  const [summaryLoading, setSummaryLoading] = useState(true);
  // "As on" a past day (worked out from the stock ledger); empty = the stock now
  const [asOf, setAsOf] = useState("");
  const [open, setOpen] = useState(null); // "racks" | "map"
  const mayMove = usePermission().hasPermission("stockTransfer_create");

  const handleTabChange = (index) => {
    setActiveTab(index);
    setSelectedCategory("all");
    setReload((prev) => prev + 1);
  };

  // The floor has one list: low stock and item types are the store's buying questions
  const handleSectionChange = (index) => {
    setSectionTab(index);
    setActiveTab(0);
    setSelectedCategory("all");
    setReload((prev) => prev + 1);
  };

  useEffect(() => {
    const loadSummary = async () => {
      try {
        setSummaryLoading(true);
        const response = await inventoryStockService.getSummary({ section });
        if (response?.status) setSummary(response.data);
      } catch (error) {
        console.error("Failed to load summary:", error);
      } finally {
        setSummaryLoading(false);
      }
    };
    loadSummary();
  }, [reload, section]);

  // Counted per item: an item kept in two bins or batches is one item. In stock / low / out of stock count usable stock
  // only: goods in quarantine, scrap, at a job worker or in transit, and expired lots, are left out (the item list's rule)
  const kpiData = summary ? [
    { key: "total", label: "Items in stock", value: summary.totalItems || 0, subtext: "Items with usable stock", colorScheme: "blue", icon: FiPackage },
    { key: "value", label: "Stock value (now)", value: formatMoney(summary.totalValue), subtext: "At valuation rate now", colorScheme: "green", icon: FiDollarSign },
    { key: "lowStock", label: "Low stock", value: summary.lowStockCount || 0, subtext: "Usable stock on hand at or below minimum (none left included)", colorScheme: summary.lowStockCount > 0 ? "red" : "gray", icon: FiAlertTriangle },
    { key: "outOfStock", label: "Out of stock", value: summary.outOfStockCount || 0, subtext: "No usable stock left", colorScheme: summary.outOfStockCount > 0 ? "warn" : "gray", icon: FiXCircle },
  ] : [];

  // One row per item over all its lots and bins (ERPNext Stock Balance); the row opens the item's page
  const columns = [
    {
      name: "Item",
      value: "itemName",
      render: (row) => (
        <Box>
          <Text fontWeight="medium" maxW="190px" whiteSpace="normal">{row.itemName || "-"}</Text>
          {row.specification && <Text fontSize="xs" color="gray.500">{row.specification}</Text>}
          {row.itemCode && <Text fontSize="xs" color="gray.500">{row.itemCode}</Text>}
        </Box>
      ),
    },
    {
      name: "Type",
      value: "itemType",
      render: (row) => {
        const key = typeKeyOf(row.itemType);
        return (
          <Badge colorScheme={TYPE_COLORS[key] || "gray"} variant="subtle" textTransform="none" fontWeight="medium" px={2} borderRadius="md">
            {labelOf("itemTypes", key) || "-"}
          </Badge>
        );
      },
    },
    {
      // Usable stock of this inventory (quarantine / expired lots are not usable)
      name: "Quantity",
      value: "quantity",
      render: (row) => (
        <Box>
          <Text fontWeight="medium">{formatQty(row.quantity || 0, row.unit) || "0"}</Text>
          {row.lots > 1 && <Text fontSize="xs" color="gray.500">{row.lots} lots · {row.bins} bin{row.bins === 1 ? "" : "s"}</Text>}
        </Box>
      ),
    },
    { name: "Reserved", value: "reserved", render: (row) => <ReservedCell row={row} /> },
    {
      // What any job may still take
      name: "Free",
      value: "free",
      render: (row) => <Text as="span" fontWeight={Number(row.free) > 0 ? "medium" : undefined} color={Number(row.free) > 0 ? "green.600" : "gray.500"}>{formatNumber(row.free || 0)}</Text>,
    },
    {
      // Everything the item holds, store and floor together: usable + quarantine (+ expired)
      name: "Item total",
      value: "itemTotal",
      render: (row) => (
        <Box>
          <Text>{formatQty(row.itemTotal || 0, row.unit) || "0"}</Text>
          {(row.quarantine > 0 || row.expired > 0) && (
            <Text fontSize="xs" color="purple.600">{[row.quarantine > 0 ? `${formatNumber(row.quarantine)} quarantine` : "", row.expired > 0 ? `${formatNumber(row.expired)} expired` : ""].filter(Boolean).join(" · ")}</Text>
          )}
        </Box>
      ),
    },
    {
      name: "Value",
      value: "value",
      render: (row) => (
        <Box>
          <Text>{formatMoney(row.value || 0)}</Text>
          {row.itemTotal > 0 && <Text fontSize="xs" color="gray.500">avg {formatRate(row.rate)}</Text>}
        </Box>
      ),
    },
    {
      // The item's newest stock movement (stock ledger)
      name: "Last update",
      value: "lastMovementAt",
      render: (row) => (row.lastMovementAt ? (
        <Box>
          <Text>{formatDateTime(row.lastMovementAt)}</Text>
          <Text fontSize="xs" color="gray.500">{timeAgo(row.lastMovementAt)}</Text>
        </Box>
      ) : <Text as="span" color="gray.400">—</Text>),
    },
    { name: "Status", render: (row) => <StatusBadge status={row.status} /> },
  ];

  // The floor shows what stands there and what is left in the store; item total and value per row are the store's
  const shownColumns = onFloor
    ? columns.filter((c) => !["itemTotal", "value"].includes(c.value)).flatMap((c) => (c.value === "free"
      ? [c, { name: "In Store", value: "inStore", render: (row) => <Text>{formatQty(row.inStore || 0, row.unit) || "0"}</Text> }]
      : [c]))
    : columns;

  const params = new URLSearchParams();
  params.set("section", section);
  if (activeTab === 1) params.set("low", "1");
  if (activeTab === 2 && selectedCategory !== "all") params.set("itemType", selectedCategory);
  if (!showZero && activeTab !== 1) params.set("zero", "hide");
  // Master › Item Groups (report 2026-12-01): the items of a group's whole branch
  if (itemGroup) params.set("itemGroup", itemGroup);
  const listUrl = `/inventory/stock/items${params.toString() ? `?${params}` : ""}`;

  return (
    <Box display="flex" flexDirection="column" h="100%">
      <Helmet>
        <title>Stock Balance | Parthoffset</title>
      </Helmet>

      <Box flexShrink={0} mb={3}>
        <Tabs index={sectionTab} onChange={handleSectionChange} colorScheme="brand" variant="enclosed">
          <TabList>
            {STOCK_SECTIONS.map((s) => <Tab key={s.value} fontWeight="semibold">{s.label}</Tab>)}
          </TabList>
        </Tabs>
      </Box>

      <Box flexShrink={0} mb={2}>
        <KPIGrid kpis={kpiData} loading={summaryLoading} />
      </Box>

      <Box flexShrink={0}>
        <HStack spacing={4} mb={4} alignItems="center" flexWrap="wrap">
          {!onFloor && (
            <Tabs index={activeTab} onChange={handleTabChange} colorScheme="brand">
              <TabList>
                <Tab>All stock</Tab>
                <Tab>Low stock</Tab>
                <Tab>By type</Tab>
              </TabList>
            </Tabs>
          )}

          {activeTab === 2 && (
            <Select
              size="sm"
              w="200px"
              value={selectedCategory}
              onChange={(e) => {
                setSelectedCategory(e.target.value);
                setItemGroup("");
                setReload((prev) => prev + 1);
              }}
              bg="white"
              borderColor="gray.300"
              aria-label="Item type"
            >
              <option value="all">All types</option>
              {itemTypes.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </Select>
          )}

          {!asOf && (
            <ItemGroupFilter
              itemType={activeTab === 2 && selectedCategory !== "all" ? selectedCategory : ""}
              value={itemGroup}
              onChange={(v) => { setItemGroup(v); setReload((prev) => prev + 1); }}
            />
          )}

          <HStack spacing={1}>
            <Text fontSize="sm" color="gray.600" whiteSpace="nowrap">As on</Text>
            <Input size="sm" type="date" w="150px" bg="white" value={asOf} max={getTodayForInput()} onChange={(e) => setAsOf(e.target.value)} aria-label="As on date" />
            {asOf && <Button size="xs" variant="ghost" onClick={() => setAsOf("")}>Now</Button>}
          </HStack>

          {activeTab !== 1 && !asOf && (
            <FormControl display="flex" alignItems="center" w="auto">
              <Switch
                id="show-zero-stock"
                size="sm"
                colorScheme="brand"
                isChecked={showZero}
                onChange={(e) => {
                  setShowZero(e.target.checked);
                  setReload((prev) => prev + 1);
                }}
              />
              <FormLabel htmlFor="show-zero-stock" mb={0} ml={2} fontSize="sm" color="gray.600">
                Show zero stock
              </FormLabel>
            </FormControl>
          )}
          <HStack spacing={2} ml="auto">
            {mayMove && <Button size="sm" variant="outline" bg="white" onClick={() => setOpen("racks")} data-testid="stock-racks">Racks</Button>}
            <Button size="sm" variant="outline" bg="white" onClick={() => setOpen("map")} data-testid="stock-floor-map">Floor map</Button>
          </HStack>
        </HStack>
        {open === "racks" && <Racks onClose={() => setOpen(null)} />}
        {open === "map" && <FloorMapDialog onClose={() => setOpen(null)} />}
      </Box>

      <Box flex="1" minH={0}>
        {asOf ? (
          <AsOfTable asOf={asOf} itemType={activeTab === 2 && selectedCategory !== "all" ? selectedCategory : ""} section={section} labelOf={labelOf} />
        ) : (
        <ListingLayout
          columns={shownColumns}
          url={listUrl}
          // A→Z by item; the server sorts the item rows (column headers sort them too)
          defaultSort="itemName"
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          reload={reload}
          query={query}
          searchFields={["itemCode", "itemName", "batchNumber"]}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          createPermission={false}
          updatePermission={false}
          deletePermission={false}
          viewPermission={true}
          // A row opens the item's page: /inventory/stock/item/<type>/<master id or ~name>
          viewurl="/inventory/stock/item"
          showStatus={false}
          showId={false}
          actionsShow={true}
          moduleName="inventoryStock"
        />
        )}
      </Box>
    </Box>
  );
}
