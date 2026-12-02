import { useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import { useSearchParams } from "react-router-dom";
import {
  FormControl, Input, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay, Select, SimpleGrid, Text, Textarea,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../manufacturing/components/JobSheetParts";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import useItemMasterOptions from "../../hooks/useItemMasterOptions";
import { makeRecordView } from "../../components/MasterRecordView";
import SearchSelect from "../../components/SearchSelect";
import { dayInIndia } from "../../../../utils/dateUtils";

const PATH = "/inventory/item-prices";
const small = { height: "1.25rem", fontSize: "0.7rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
const TABS = {
  current: { label: "Current", color: "#1BC5BD", statuses: ["current"] },
  future: { label: "Not yet in force", color: "#275B9B", statuses: ["future"] },
  ended: { label: "Ended", color: "#4A5568", statuses: ["ended"] },
  all: { label: "All", color: "#718096", statuses: ["current", "future", "ended"] },
};
/** A product is sold by the piece: its prices are per Nos */
const PRODUCT_UOM = "Nos";
/** The bought item types and where each one is searched */
const ITEM_SOURCES = {
  paper: { label: "Paper", url: "/paper/dropdown?status=1", searchParam: "search", name: (r) => r.name },
  ink: { label: "Ink & chemical", url: "/ink-and-chemical/dropdown?status=1", searchParam: "search", name: (r) => r.materialName || r.name },
  films: { label: "Films", url: "/inventory/other-items?type=films", searchParam: "q", name: (r) => r.name },
  packing: { label: "Packing material", url: "/inventory/other-items?type=packing", searchParam: "q", name: (r) => r.name },
  other: { label: "Other", url: "/inventory/other-items?type=other", searchParam: "q", name: (r) => r.name },
};
const day = (v) => (v ? String(v).slice(0, 10) : "");
const what = (r) => (r.productName ? `${r.productName}${r.productCode ? ` (${r.productCode})` : ""}` : `${r.itemName || "-"}${r.itemCode ? ` (${r.itemCode})` : ""}`);
const party = (r) => r.customerName || r.supplierName || "Anyone";

const View = makeRecordView({
  path: PATH, noun: "item price", testId: "item-price-view",
  words: { rate: "Rate", uom: "UOM", validFrom: "Valid From", validUpto: "Valid Upto", customerId: "Customer", supplierId: "Supplier", priceListId: "Price List", note: "Note", price: "Price" },
  fields: (r) => [["Price List", r.priceListName], [r.productId ? "Product" : "Item", what(r)], [r.selling ? "Customer" : "Supplier", party(r)], ["UOM", r.uom],
    ["Rate", r.priceListRate], ["Valid From", day(r.validFrom)], ["Valid Upto", day(r.validUpto) || "Open"], ["State", TABS[r.state]?.label || r.state], ["Note", r.note]],
});

/**
 * Master › Item Price (ERPNext: Item Price): a rate on a price list for a product (a selling list: the Customer PO line's
 * rate) or an item (a buying list: the PO line's rate), for one customer / supplier or anyone, in a unit, valid from a
 * date to a date or open. A line takes the party's own price, else the list's, valid on its date. A price in force is
 * ended (its Valid Upto set), not removed; one not yet in force may be removed. ?product= / ?priceList= open it for one
 * product (the Product page's Item Price connection) or one list. Rights: itemPrice_read, _create, _update
 */
export default function ItemPrices() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const [params] = useSearchParams();
  const productFilter = params.get("product") || "";
  const listFilter = params.get("priceList") || "";
  const { options: lists } = useItemMasterOptions("priceLists");
  const mayAdd = hasPermission("itemPrice_create");
  const mayChange = hasPermission("itemPrice_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("current");
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const url = `${PATH}${productFilter || listFilter ? `?${[productFilter && `product=${encodeURIComponent(productFilter)}`, listFilter && `priceList=${encodeURIComponent(listFilter)}`].filter(Boolean).join("&")}` : ""}`;

  const list = useMemo(() => lists.find((l) => l._id === form?.priceList), [lists, form?.priceList]);
  // What the price is for: a selling-only list a product, a buying-only one an item; a list that does both: as chosen
  const kind = form?.id ? form.kind : list ? (list.selling && !list.buying ? "product" : !list.selling && list.buying ? "item" : form?.kind) : form?.kind;

  const send = async (action, title, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess(title, words);
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the item price");
    } finally {
      setSaving(false);
    }
  };
  const blank = () => ({ priceList: listFilter || "", kind: productFilter ? "product" : "", product: productFilter, productLabel: "", item: "", itemLabel: "", itemType: "paper", units: [],
    customer: "", customerLabel: "", supplier: "", supplierLabel: "", uom: "", priceListRate: "", validFrom: dayInIndia(), validUpto: "", note: "" });
  const openEdit = (r) => setForm({
    id: r._id, priceList: r.priceListId, kind: r.productId ? "product" : "item", product: r.productId || "", productLabel: r.productId ? what(r) : "", item: r.itemId || "", itemLabel: r.itemId ? what(r) : "",
    units: [r.uom], customer: r.customerId || "", customerLabel: r.customerName || "", supplier: r.supplierId || "", supplierLabel: r.supplierName || "", uom: r.uom,
    priceListRate: String(r.priceListRate), validFrom: day(r.validFrom), validUpto: day(r.validUpto), note: r.note || "",
  });
  const save = () => {
    const body = {
      priceList: form.priceList, priceListRate: form.priceListRate === "" ? null : Number(form.priceListRate), validFrom: form.validFrom || null, validUpto: form.validUpto || null, note: form.note || null,
      ...(kind === "product" ? { customer: form.customer || null, uom: PRODUCT_UOM } : { supplier: form.supplier || null, uom: form.uom || null }),
      ...(form.id ? {} : kind === "product" ? { product: form.product } : { item: form.item }),
    };
    return send(() => (form.id ? apiClient.put(`${PATH}/${form.id}`, body) : apiClient.post(PATH, body)), "Saved", `The price of ${kind === "product" ? form.productLabel || "the product" : form.itemLabel || "the item"} is saved`);
  };
  const remove = (r, reason) => send(() => apiClient.delete(`${PATH}/${r._id}${reason ? `?reason=${encodeURIComponent(reason)}` : ""}`), "Removed", `The price of ${what(r)} from ${day(r.validFrom)} is removed`);
  const missing = !form ? true : !form.priceList || !kind || (kind === "product" ? !form.product : !form.item) || form.priceListRate === "" || !form.validFrom;

  return (
    <>
      <Helmet><title>Item Price | Parthoffset</title></Helmet>
      {(productFilter || listFilter) && <Text fontSize="sm" px={4} pt={3} color="gray.600">Showing the prices of one {productFilter ? "product" : "price list"} (open Item Price from the menu for every price).</Text>}
      <ListingLayout
        url={url}
        jobSheetStyle
        searchFields={["productName", "itemName"]}
        preFilters={{ priceState: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "Price List", value: "priceListName", render: (r) => r.priceListName },
          { name: "Item Code / Product", value: "productName", render: (r) => <Text as="span" fontWeight="semibold">{what(r)}</Text> },
          { name: "Customer / Supplier", value: "customerName", render: (r) => party(r) },
          { name: "UOM", value: "uom", render: (r) => r.uom },
          { name: "Rate", value: "priceListRate", render: (r) => r.priceListRate },
          { name: "Valid From", value: "validFrom", render: (r) => day(r.validFrom) },
          { name: "Valid Upto", value: "validUpto", render: (r) => day(r.validUpto) || "Open" },
          { name: "State", value: "state", render: (r) => <StatusBadge tabs={TABS} status={r.state} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="item-price-tabs" />}
        createPermission={mayAdd}
        onCreateClick={() => setForm(blank())}
        updatePermission={mayChange}
        onEditClick={openEdit}
        deletePermission={false}
        viewPermission
        ViewComponent={View}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (r.state === "future" ? (
          <CustomAlertDialog
            button={<CustomButton variant="outline" style={small} isDisabled={saving}>Remove</CustomButton>}
            title="Remove this price"
            description={`The price of ${what(r)} from ${day(r.validFrom)} is not in force yet: it goes. A price in force is ended instead (Edit, Valid Upto).`}
            confirmFunction={(reason) => remove(r, reason)}
            confirmButton="Remove"
            cancelButton="Close"
            moduleName="itemPrice"
            deactivating
            confirmColorScheme="red"
          />
        ) : null) : null}
        moduleName="item-prices"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="xl">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? "Item Price" : "New Item Price"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <SimpleGrid columns={1} spacing={3}>
                <FormControl isRequired>
                  <CustomFormLabel>Price List</CustomFormLabel>
                  <Select size="sm" aria-label="Price List" value={form.priceList} onChange={(e) => set("priceList", e.target.value)}>
                    <option value="">Select</option>
                    {form.priceList && !lists.some((l) => l._id === form.priceList) && <option value={form.priceList}>Its price list (disabled)</option>}
                    {lists.map((l) => <option key={l._id} value={l._id}>{l.priceListName} ({[l.selling && "Selling", l.buying && "Buying"].filter(Boolean).join(", ")})</option>)}
                  </Select>
                </FormControl>
                {!form.id && list?.selling && list?.buying && (
                  <FormControl isRequired>
                    <CustomFormLabel>Price Of</CustomFormLabel>
                    <Select size="sm" aria-label="Price Of" value={form.kind} onChange={(e) => set("kind", e.target.value)}>
                      <option value="">Select</option>
                      <option value="product">A product (selling)</option>
                      <option value="item">An item (buying)</option>
                    </Select>
                  </FormControl>
                )}
                {kind === "product" && (
                  <>
                    <FormControl isRequired>
                      <CustomFormLabel>Product</CustomFormLabel>
                      {form.id ? <Text fontSize="sm">{form.productLabel}</Text> : (
                        <SearchSelect url="/product/dropdown?status=1" ariaLabel="Product" value={form.product} valueLabel={form.productLabel || (productFilter ? "The product opened" : "")}
                          labelOf={(p) => `${p.productName}${p.productCode ? ` (${p.productCode})` : ""}`}
                          onChange={(id, row) => setForm((f) => ({ ...f, product: id, productLabel: row ? `${row.productName}${row.productCode ? ` (${row.productCode})` : ""}` : "" }))} />
                      )}
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Customer</CustomFormLabel>
                      <SearchSelect url="/client/dropdown?status=1" ariaLabel="Customer" value={form.customer} valueLabel={form.customerLabel} placeholder="Anyone: leave empty"
                        labelOf={(c) => `${c.clientName}${c.clientCode ? ` (${c.clientCode})` : ""}`}
                        onChange={(id, row) => setForm((f) => ({ ...f, customer: id, customerLabel: row?.clientName || "" }))} />
                      <Text fontSize="xs" color="gray.600" mt={1}>A customer's own price comes before the list's price for anyone. The rate is per {PRODUCT_UOM}.</Text>
                    </FormControl>
                  </>
                )}
                {kind === "item" && (
                  <>
                    {!form.id && (
                      <FormControl>
                        <CustomFormLabel>Item type</CustomFormLabel>
                        <Select size="sm" aria-label="Item type" value={form.itemType} onChange={(e) => setForm((f) => ({ ...f, itemType: e.target.value, item: "", itemLabel: "", units: [], uom: "" }))}>
                          {Object.entries(ITEM_SOURCES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                        </Select>
                      </FormControl>
                    )}
                    <FormControl isRequired>
                      <CustomFormLabel>Item</CustomFormLabel>
                      {form.id ? <Text fontSize="sm">{form.itemLabel}</Text> : (
                        <SearchSelect url={ITEM_SOURCES[form.itemType].url} searchParam={ITEM_SOURCES[form.itemType].searchParam} ariaLabel="Item" value={form.item} valueLabel={form.itemLabel}
                          labelOf={(r) => `${ITEM_SOURCES[form.itemType].name(r)}${r.code || r.itemCode ? ` (${r.code || r.itemCode})` : ""}`}
                          onChange={(id, row) => {
                            const stock = row ? row.stockUom || row.unitSymbol || "" : "";
                            const units = row ? [...new Set([stock, ...(row.purchaseUoms || []).map((u) => u.uom)].filter(Boolean))] : [];
                            setForm((f) => ({ ...f, item: id, itemLabel: row ? ITEM_SOURCES[f.itemType].name(row) : "", units, uom: row?.purchaseUom || stock }));
                          }} />
                      )}
                    </FormControl>
                    <FormControl isRequired>
                      <CustomFormLabel>UOM</CustomFormLabel>
                      <Select size="sm" aria-label="UOM" value={form.uom} onChange={(e) => set("uom", e.target.value)}>
                        {!form.units.length && <option value="">Choose the item first</option>}
                        {form.units.map((u) => <option key={u} value={u}>{u}</option>)}
                      </Select>
                      <Text fontSize="xs" color="gray.600" mt={1}>A PO line in another unit takes this price times the unit's factor when it is in the stock unit.</Text>
                    </FormControl>
                    <FormControl>
                      <CustomFormLabel>Supplier</CustomFormLabel>
                      <SearchSelect url="/supplier/dropdown?status=1" ariaLabel="Supplier" value={form.supplier} valueLabel={form.supplierLabel} placeholder="Anyone: leave empty"
                        labelOf={(s) => `${s.supplierName}${s.supplierCode ? ` (${s.supplierCode})` : ""}`}
                        onChange={(id, row) => setForm((f) => ({ ...f, supplier: id, supplierLabel: row?.supplierName || "" }))} />
                    </FormControl>
                  </>
                )}
                <SimpleGrid columns={{ base: 1, md: 3 }} spacing={3}>
                  <FormControl isRequired>
                    <CustomFormLabel>Rate</CustomFormLabel>
                    <Input size="sm" type="number" min="0" step="0.0001" aria-label="Rate" value={form.priceListRate} onChange={(e) => set("priceListRate", e.target.value)} />
                  </FormControl>
                  <FormControl isRequired>
                    <CustomFormLabel>Valid From</CustomFormLabel>
                    <Input size="sm" type="date" aria-label="Valid From" value={form.validFrom} onChange={(e) => set("validFrom", e.target.value)} />
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Valid Upto</CustomFormLabel>
                    <Input size="sm" type="date" aria-label="Valid Upto" value={form.validUpto} onChange={(e) => set("validUpto", e.target.value)} />
                  </FormControl>
                </SimpleGrid>
                <Text fontSize="xs" color="gray.600">Empty Valid Upto: open. To end a price in force, set its Valid Upto.</Text>
                <FormControl>
                  <CustomFormLabel>Note</CustomFormLabel>
                  <Textarea size="sm" rows={2} aria-label="Note" value={form.note} onChange={(e) => set("note", e.target.value)} />
                </FormControl>
              </SimpleGrid>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main} isDisabled={missing}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
