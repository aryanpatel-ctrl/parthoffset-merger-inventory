import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, Flex, Input, Link, Select, Text, Textarea } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatMoney, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import { dayIn } from "../../../utils/companyTime";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
const str = (v) => (v === null || v === undefined ? "" : String(v));
const numberOr = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
/** The courier's details: typed in a draft and once submitted (ERPNext's allow-on-submit, no courier link here) */
const COURIER = [["serviceProvider", "Service Provider"], ["carrier", "Carrier"], ["carrierService", "Carrier Service"], ["awbNumber", "AWB Number"], ["shipmentRef", "Shipment ID"], ["shipmentAmount", "Shipment Amount", "number"], ["trackingUrl", "Tracking URL"], ["trackingStatusInfo", "Tracking Status Info"]];
const AFTER_SUBMIT = ["pickupDate", "pickupFrom", "pickupTo", "trackingStatus", ...COURIER.map(([k]) => k)];
const formOf = (s) => ({
  pickupFromType: s.pickupFromType, pickupPartyId: idOf(s.pickupPartyId), pickupAddress: str(s.pickupAddress), pickupContact: str(s.pickupContact),
  deliveryToType: s.deliveryToType, deliveryPartyId: idOf(s.deliveryPartyId), deliveryAddress: str(s.deliveryAddress), deliveryContact: str(s.deliveryContact),
  pickupDate: str(s.pickupDate), pickupFrom: str(s.pickupFrom), pickupTo: str(s.pickupTo), shipmentType: s.shipmentType, pickupType: s.pickupType, pallets: !!s.pallets,
  descriptionOfContent: str(s.descriptionOfContent), valueOfGoods: str(s.valueOfGoods), trackingStatus: str(s.trackingStatus),
  ...Object.fromEntries(COURIER.map(([k]) => [k, str(s[k])])),
  parcels: (s.parcels || []).map((p) => ({ length: str(p.length), width: str(p.width), height: str(p.height), weight: str(p.weight), count: str(p.count) })),
  dispatchIds: (s.dispatches || []).map((d) => idOf(d._id ?? d.id)),
});
const today = () => dayIn();
const EMPTY = { ...formOf({ pickupFromType: "Company", deliveryToType: "Customer", pickupFrom: "09:00", pickupTo: "17:00", shipmentType: "Goods", pickupType: "Pickup", pickupDate: today(), valueOfGoods: "" }) };

/**
 * A Shipment (ERPNext: Shipment, owner 2026-12-02): Pickup from and Delivery to (Company / Customer / Supplier, the
 * address and contact), its Parcels (Length, Width, Height cm, Weight kg, Count; Total Weight), the shipment details
 * (Value of Goods, Pickup Date and times, Shipment Type, Pickup Type, Pallets, Description of Content), the dispatches it
 * carries and the courier's details. New and a draft change in place, Save then Submit; submitted, Edit changes only the
 * pickup date and times, the Tracking Status and the courier's details. Cancel with a reason in Status ▾
 */
export default function ShipmentDoc() {
  const { id } = useParams();
  const isNew = !id;
  const location = useLocation();
  const editing = isNew || location.pathname.includes("/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const { doc: s, error: failed, reload } = useFlowDoc(isNew ? null : `/shipment/${id}`);
  const { busy, act } = useDocAction();
  const [options, setOptions] = useState(null);
  // Opened from a challan's Shipment… (ERPNext: Delivery Note › Create › Shipment): its fields filled, not saved yet
  const prefill = isNew ? location.state?.prefill ?? null : null;
  const [form, setForm] = useState(isNew ? { ...EMPTY, ...(prefill ? { ...formOf({ ...EMPTY, ...prefill, parcels: [], dispatches: [] }), dispatchIds: (prefill.dispatchIds || []).map(idOf), valueOfGoods: "" } : {}) } : null);
  const [cancelling, setCancelling] = useState(false);
  const status = s?.status;
  const open = editing && mayWrite && (isNew || status === "draft");
  const later = editing && mayWrite && status === "submitted";
  useEffect(() => { if (s) setForm(formOf(s)); }, [s]);
  useEffect(() => {
    if (!open && !later) return;
    const plantId = idOf(s?.plantId) || idOf(prefill?.plantId);
    apiClient.get(`/shipment/form${plantId ? `?plantId=${plantId}` : ""}`).then((res) => setOptions(res.data)).catch(() => setOptions({ companies: [], customers: [], suppliers: [], dispatches: [] }));
  }, [open, later, s?.plantId, prefill?.plantId]);
  useEffect(() => {
    // A new one from the plant: its company and address to pick up from
    if (isNew && options && !form.pickupPartyId && !form.pickupAddress) setForm((f) => ({ ...f, pickupPartyId: idOf(options.companyId), pickupAddress: options.plantAddress || "" }));
  }, [isNew, options, form?.pickupPartyId, form?.pickupAddress]);
  const dirty = useMemo(() => !!(form && (isNew ? true : s && JSON.stringify(form) !== JSON.stringify(formOf(s)))), [form, s, isNew]);
  if (failed) return <DocNotFound name="Shipment" backTo="/admin/dispatch/shipment" backLabel="Back to Shipments" error={failed} onRetry={reload} />;
  if ((!isNew && !s) || !form || ((open || later) && !options)) return <DocLoading name="Shipment" />;

  const cancelled = status === "cancelled";
  const can = (k) => open || (later && AFTER_SUBMIT.includes(k));
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setParcel = (i, k, v) => setForm((f) => ({ ...f, parcels: f.parcels.map((p, n) => (n === i ? { ...p, [k]: v } : p)) }));
  const body = () => {
    const all = {
      ...form, pallets: !!form.pallets, valueOfGoods: numberOr(form.valueOfGoods), shipmentAmount: numberOr(form.shipmentAmount), trackingStatus: form.trackingStatus || null,
      pickupPartyId: form.pickupPartyId || null, deliveryPartyId: form.deliveryPartyId || null,
      parcels: form.parcels.map((p) => ({ length: numberOr(p.length), width: numberOr(p.width), height: numberOr(p.height), weight: numberOr(p.weight), count: numberOr(p.count) })),
    };
    return later ? Object.fromEntries(AFTER_SUBMIT.map((k) => [k, all[k] === "" ? null : all[k]])) : all;
  };
  const save = async () => {
    if (isNew) {
      const made = await act(() => apiClient.post("/shipment", { ...body(), plantId: idOf(prefill?.plantId) || options?.plantId }), { title: "Saved", message: "The Shipment is saved as a draft" }, "Not saved");
      if (made?.data) navigate(`/admin/dispatch/shipment/edit/${made.data._id}`, { replace: true });
    } else await act(() => apiClient.put(`/shipment/${id}`, body()), { title: "Saved", message: `${s.number} saved` }, "Not saved");
  };
  const submit = () => act(() => apiClient.post(`/shipment/${id}/submit`, {}), { title: "Submitted", message: `${s.number} is submitted` }, "Not submitted");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/shipment/${id}/cancel`, { reason }), { title: "Cancelled", message: `${s.number} is cancelled` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const partiesOf = (type) => (type === "Company" ? options?.companies : type === "Supplier" ? options?.suppliers : options?.customers) || [];
  const totalWeight = Math.round(form.parcels.reduce((t, p) => t + (Number(p.weight) || 0) * (Number(p.count) || 0), 0) * 1000) / 1000;
  const box = (k, testId, props = {}) => (can(k) ? <Input size="sm" value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={testId} {...props} /> : str(s?.[k]) || "");
  const pick = (k, list, testId) => (can(k) ? <Select size="sm" value={form[k]} onChange={(e) => set(k, e.target.value)} data-testid={testId}>{list.map((x) => <option key={x} value={x}>{x}</option>)}</Select> : s?.[k]);
  const side = (prefix, label) => {
    const typeKey = prefix === "pickup" ? "pickupFromType" : "deliveryToType";
    return [
      { label, value: can(typeKey) ? (
        <Select size="sm" value={form[typeKey]} onChange={(e) => setForm((f) => ({ ...f, [typeKey]: e.target.value, [`${prefix}PartyId`]: "" }))} data-testid={`shp-${prefix}-type`}>
          {["Company", "Customer", "Supplier"].map((x) => <option key={x} value={x}>{x}</option>)}
        </Select>
      ) : s?.[typeKey] },
      { label: form[typeKey], value: can(typeKey) ? (
        <Select size="sm" value={form[`${prefix}PartyId`]} onChange={(e) => set(`${prefix}PartyId`, e.target.value)} placeholder="-" data-testid={`shp-${prefix}-party`}>
          {partiesOf(form[typeKey]).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
        </Select>
      ) : s?.[`${prefix}Name`] },
      { label: "Address", value: can(`${prefix}Address`) || open ? <Textarea size="sm" rows={3} value={form[`${prefix}Address`]} onChange={(e) => set(`${prefix}Address`, e.target.value)} data-testid={`shp-${prefix}-address`} /> : <Text fontSize="sm" whiteSpace="pre-wrap">{s?.[`${prefix}Address`]}</Text> },
      { label: "Contact", value: open ? <Input size="sm" value={form[`${prefix}Contact`]} onChange={(e) => set(`${prefix}Contact`, e.target.value)} /> : s?.[`${prefix}Contact`] },
    ];
  };
  const headline = isNew ? { color: "blue", text: "A new shipment: who it goes from and to, its parcels and the Value of Goods; Save, then Submit." }
    : cancelled ? { color: "red", text: `Cancelled${s.cancelReason ? `: ${s.cancelReason}` : ""}.` }
      : status === "draft" ? { color: "orange", text: `Draft: ${s.parcels.reduce((t, p) => t + p.count, 0)} parcel(s), ${formatNumber(s.totalWeight)} kg to ${s.deliveryName || "the receiver"}. Submit when it is ready to go.` }
        : { color: s.trackingStatus === "Delivered" ? "green" : s.trackingStatus === "Lost" ? "red" : "blue", text: `Submitted: pickup ${formatDate(s.pickupDate)} ${s.pickupFrom}–${s.pickupTo}${s.carrier ? ` by ${s.carrier}` : ""}${s.awbNumber ? `, AWB ${s.awbNumber}` : ""}. Tracking: ${s.trackingStatus || "not set"}.` };
  const title = isNew ? "New Shipment" : s.number;
  const primary = !mayWrite ? undefined
    : open ? (isNew || dirty ? { label: "Save", onClick: save, isLoading: busy } : { label: "Submit", onClick: submit, isLoading: busy })
      : later ? (dirty ? { label: "Save", onClick: save, isLoading: busy } : undefined)
        : !editing && !cancelled ? { label: "Edit", onClick: () => navigate(`/admin/dispatch/shipment/edit/${id}`) } : undefined;

  return (
    <Box bg="white" minH="100%">
      <Helmet><title>{`${title} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={title} indicator={s ? <span data-testid="shp-status"><IndicatorPill type="shipment" doc={s} /></span> : <IndicatorPill label="Not saved" color="orange" />}
        subtitle={s ? `${s.pickupName || s.pickupFromType} → ${s.deliveryName || s.deliveryToType} · ${formatDate(s.pickupDate)}` : options?.plantName}
        primary={primary}
        secondary={!isNew && dirty && (open || later) ? [{ label: "Undo changes", onClick: () => setForm(formOf(s)) }] : []}
        menus={editing && mayWrite && s && !cancelled ? [{ label: "Status", items: [{ label: status === "draft" ? "Cancel draft…" : "Cancel Shipment…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="shp-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="Pickup from / Delivery to">
              <ErpFields columns={[side("pickup", "Pickup from"), side("delivery", "Delivery to")]} />
            </ErpSection>
            <ErpSection title="Parcels" right={open ? <Text as="button" type="button" fontSize="sm" color="fg.link" onClick={() => setForm((f) => ({ ...f, parcels: [...f.parcels, { length: "", width: "", height: "", weight: "", count: "1" }] }))} data-testid="shp-add-parcel">Add Row</Text> : null}>
              <ErpGrid testId="shp-parcels" rows={form.parcels.map((p, i) => ({ ...p, i }))} rowKey={(p) => String(p.i)} empty="No parcels yet" columns={[
                ...["length", "width", "height"].map((k) => ({ key: k, label: `${k[0].toUpperCase()}${k.slice(1)} (cm)`, isNumeric: true, render: (p) => (open ? <Input size="sm" type="number" min={0} w="6rem" value={p[k]} onChange={(e) => setParcel(p.i, k, e.target.value)} /> : p[k]) })),
                { key: "weight", label: "Weight (kg)", isNumeric: true, render: (p) => (open ? <Input size="sm" type="number" min={0} w="6rem" value={p.weight} onChange={(e) => setParcel(p.i, "weight", e.target.value)} data-testid={`shp-weight-${p.i + 1}`} /> : p.weight) },
                { key: "count", label: "Count", isNumeric: true, render: (p) => (open ? <Input size="sm" type="number" min={1} w="5rem" value={p.count} onChange={(e) => setParcel(p.i, "count", e.target.value)} data-testid={`shp-count-${p.i + 1}`} /> : p.count) },
                ...(open ? [{ key: "remove", label: "", render: (p) => <Text as="button" type="button" fontSize="xs" color="indicator.red.fg" onClick={() => setForm((f) => ({ ...f, parcels: f.parcels.filter((_, n) => n !== p.i) }))}>Remove</Text> }] : []),
              ]} />
              <Text fontSize="sm" mt={2} data-testid="shp-total-weight">{`Total Weight (kg): ${formatNumber(open ? totalWeight : s?.totalWeight ?? 0)}`}</Text>
            </ErpSection>
            <ErpSection title="Shipment Details">
              <ErpFields columns={[
                [
                  { label: "Value of Goods", value: open ? <Input size="sm" type="number" min={0} w="10rem" value={form.valueOfGoods} onChange={(e) => set("valueOfGoods", e.target.value)} data-testid="shp-value" /> : formatMoney(s.valueOfGoods) },
                  { label: "Pickup Date", value: box("pickupDate", "shp-pickup-date", { type: "date", w: "11rem" }) },
                  { label: "Pickup from", value: box("pickupFrom", "shp-pickup-from", { type: "time", w: "8rem" }) },
                  { label: "Pickup to", value: box("pickupTo", "shp-pickup-to", { type: "time", w: "8rem" }) },
                ],
                [
                  { label: "Shipment Type", value: pick("shipmentType", ["Goods", "Documents"], "shp-type") },
                  { label: "Pickup Type", value: pick("pickupType", ["Pickup", "Self delivery"], "shp-pickup-type") },
                  { label: "Pallets", value: open ? <Checkbox isChecked={form.pallets} onChange={(e) => set("pallets", e.target.checked)}>Yes</Checkbox> : s.pallets ? "Yes" : "No" },
                  { label: "Description of Content", value: open ? <Textarea size="sm" rows={2} value={form.descriptionOfContent} onChange={(e) => set("descriptionOfContent", e.target.value)} data-testid="shp-content" /> : s.descriptionOfContent },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Dispatches" right={open && (options?.dispatches || []).length ? (
              <Select size="sm" w="18rem" value="" placeholder="Add a dispatched challan" onChange={(e) => e.target.value && setForm((f) => ({ ...f, dispatchIds: f.dispatchIds.includes(e.target.value) ? f.dispatchIds : [...f.dispatchIds, e.target.value] }))} data-testid="shp-add-dispatch">
                {(options.dispatches || []).filter((d) => !form.dispatchIds.includes(d._id)).map((d) => <option key={d._id} value={d._id}>{`${d.number}${d.challanNo ? ` · ${d.challanNo}` : ""} · ${d.clientName}`}</option>)}
              </Select>
            ) : null}>
              <ErpGrid testId="shp-dispatches" rows={form.dispatchIds.map((did, i) => ({ did, i, d: (s?.dispatches || []).find((x) => idOf(x._id ?? x.id) === did) || (options?.dispatches || []).find((x) => x._id === did) || {} }))} rowKey={(r) => r.did} empty="No dispatch on it" columns={[
                { key: "number", label: "Dispatch", render: (r) => <Link as={RouterLink} to="/admin/dispatch" state={{ search: r.d.challanNo || r.d.number }} color="fg.link">{r.d.number || r.did}</Link> },
                { key: "challan", label: "Challan No", render: (r) => r.d.challanNo || "" },
                { key: "date", label: "Date", render: (r) => (r.d.challanDate ? formatDate(r.d.challanDate) : "") },
                { key: "client", label: "Customer", render: (r) => r.d.clientName || "" },
                ...(open ? [{ key: "remove", label: "", render: (r) => <Text as="button" type="button" fontSize="xs" color="indicator.red.fg" onClick={() => setForm((f) => ({ ...f, dispatchIds: f.dispatchIds.filter((x) => x !== r.did) }))}>Remove</Text> }] : []),
              ]} />
            </ErpSection>
            <ErpSection title="Shipment Information">
              <ErpFields columns={[
                COURIER.slice(0, 4).map(([k, label, type]) => ({ label, value: box(k, `shp-${k}`, type ? { type } : {}) })),
                [...COURIER.slice(4).map(([k, label, type]) => ({ label, value: k === "shipmentAmount" && !can(k) ? (s?.shipmentAmount === null ? "" : formatMoney(s?.shipmentAmount)) : box(k, `shp-${k}`, type ? { type } : {}) })),
                  { label: "Tracking Status", value: can("trackingStatus") ? <Select size="sm" value={form.trackingStatus} onChange={(e) => set("trackingStatus", e.target.value)} placeholder="-" data-testid="shp-tracking">{["In Progress", "Delivered", "Returned", "Lost"].map((x) => <option key={x} value={x}>{x}</option>)}</Select> : s?.trackingStatus }],
              ]} />
            </ErpSection>
          </ErpCard>
          {s && <ErpCard mt={4}><DocTimeline docId={id} testId="shp-activity" /></ErpCard>}
        </Box>
        {s && (
          <ErpSidebar side="right" testId="shp-connections" groups={[
            { label: "Dispatch", items: (s.dispatches || []).map((d) => ({ key: idOf(d._id ?? d.id), label: d.number, sub: d.challanNo ? `challan ${d.challanNo}` : d.status, to: "/admin/dispatch", state: { search: d.challanNo || d.number } })) },
          ]} />
        )}
      </Flex>
      <ReasonDialog isOpen={cancelling} title={`Cancel ${s?.number}?`} prompt="The shipment is cancelled; its dispatches stay as they are."
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
