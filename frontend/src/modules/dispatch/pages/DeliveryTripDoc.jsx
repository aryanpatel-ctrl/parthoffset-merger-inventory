import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink, useLocation, useNavigate, useParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { Box, Checkbox, Flex, Input, Link, Select, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import DocLoading from "../../../shared/doc/DocLoading";
import DocNotFound from "../../../shared/doc/DocNotFound";
import DocTimeline from "../../../shared/doc/DocTimeline";
import { useDocAction, useFlowDoc } from "../../../shared/doc/useFlowDoc";
import { formatDate, formatDateTime, formatNumber } from "../../../shared/doc/format.js";
import { ErpCard, ErpFields, ErpGrid, ErpHeadline, ErpPageHead, ErpSection, ErpSidebar, IndicatorPill } from "../../../shared/erp";
import ErpDialog from "../../../shared/erp/ErpDialog";

const idOf = (v) => (v && typeof v === "object" ? v._id ?? v.id : v) || "";
/** An instant as the datetime box shows it (the browser's local time) */
const localOf = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const isoOf = (local) => (local ? new Date(local).toISOString() : null);
const numberOr = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
const stopOf = (s) => ({
  dispatchId: idOf(s.dispatch?._id ?? s.dispatch?.id) || "", dispatchNo: s.dispatch?.number || "", challanNo: s.dispatch?.challanNo || "", dispatchStatus: s.dispatch?.status || "",
  clientId: idOf(s.clientId), clientName: s.clientName || "", address: s.address || "", contact: s.contact || "", details: s.details || "",
  estimatedArrival: localOf(s.estimatedArrival), distance: s.distance === null || s.distance === undefined ? "" : String(s.distance),
});
const formOf = (t) => ({
  vehicleId: idOf(t.vehicleId), driverId: idOf(t.driverId), departureTime: localOf(t.departureTime), totalDistance: t.totalDistance === null || t.totalDistance === undefined ? "" : String(t.totalDistance),
  stops: (t.stops || []).map(stopOf),
});
const EMPTY = { vehicleId: "", driverId: "", departureTime: "", totalDistance: "", stops: [] };

/** ERPNext's Get Delivery Notes: the dispatches of the plant on no live trip, ticked to add as stops */
function GetDispatches({ isOpen, onClose, plantId, tripId, have, onAdd }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState([]);
  useEffect(() => {
    if (!isOpen) return;
    setPicked([]);
    const params = new URLSearchParams({ ...(plantId ? { plantId } : {}), ...(tripId ? { tripId } : {}), ...(q ? { q } : {}) });
    apiClient.get(`/delivery-trip/dispatches?${params}`).then((res) => setRows(res.data || [])).catch(() => setRows([]));
  }, [isOpen, q, plantId, tripId]);
  const shown = (rows || []).filter((r) => !have.includes(r._id));
  return (
    <ErpDialog isOpen={isOpen} onClose={onClose} title="Get Dispatches" testId="dt-get-dispatches" saveLabel={`Add ${picked.length || ""} as stops`} saveDisabled={!picked.length}
      onSave={() => { onAdd(shown.filter((r) => picked.includes(r._id))); onClose(); }} size="3xl">
      <Input size="sm" placeholder="Search dispatch, challan or customer" value={q} onChange={(e) => setQ(e.target.value)} mb={3} />
      {!rows ? <Text fontSize="sm">Loading…</Text> : !shown.length ? <Text fontSize="sm" color="fg.subtle">No dispatch waits for a trip.</Text> : (
        <Table size="sm">
          <Thead><Tr><Th /><Th>Dispatch</Th><Th>Challan</Th><Th>Date</Th><Th>Customer</Th><Th isNumeric>Qty</Th><Th>Status</Th></Tr></Thead>
          <Tbody>
            {shown.map((r) => (
              <Tr key={r._id}>
                <Td><Checkbox isChecked={picked.includes(r._id)} onChange={(e) => setPicked((p) => (e.target.checked ? [...p, r._id] : p.filter((x) => x !== r._id)))} data-testid={`dt-pick-${r.number}`} /></Td>
                <Td>{r.number}</Td><Td>{r.challanNo || "-"}</Td><Td>{formatDate(r.challanDate)}</Td><Td>{r.clientName}</Td><Td isNumeric>{formatNumber(r.totalQty)}</Td>
                <Td>{r.status === "draft" ? <Text as="span" color="indicator.red.fg">Draft</Text> : "Dispatched"}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
    </ErpDialog>
  );
}

/**
 * A Delivery Trip (ERPNext: Delivery Trip, owner 2026-12-02): Vehicle, Driver, Departure Time, Total Estimated Distance
 * and its Delivery Stops (Customer, Address, Contact, the Dispatch, Estimated Arrival, Distance, Details). New and a
 * draft are changed in place (Get Dispatches adds the plant's dispatches waiting for a trip, Add Stop a stop typed);
 * Save, then Submit (Scheduled: a driver set, no draft dispatch). Submitted, each stop is ticked Visited (In Transit,
 * then Completed). Cancel with a reason in Status ▾: its dispatches lose the trip
 */
export default function DeliveryTripDoc() {
  const { id } = useParams();
  const isNew = !id;
  const location = useLocation();
  const editing = isNew || location.pathname.includes("/edit/");
  const navigate = useNavigate();
  const { hasPermission } = usePermission();
  const mayWrite = hasPermission("dispatch_create");
  const { doc: t, error: failed, reload } = useFlowDoc(isNew ? null : `/delivery-trip/${id}`);
  const { busy, act } = useDocAction();
  const [options, setOptions] = useState(null);
  const [form, setForm] = useState(isNew ? EMPTY : null);
  const [getting, setGetting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const draft = isNew || t?.status === "draft";
  const changing = editing && mayWrite && draft;
  useEffect(() => { if (t) setForm(formOf(t)); }, [t]);
  useEffect(() => {
    if (!changing) return;
    apiClient.get(`/delivery-trip/form${t?.plantId ? `?plantId=${idOf(t.plantId)}` : ""}`).then((res) => setOptions(res.data)).catch(() => setOptions({ vehicles: [], drivers: [], customers: [] }));
  }, [changing, t?.plantId]);
  const dirty = useMemo(() => !!(form && (isNew ? JSON.stringify(form) !== JSON.stringify(EMPTY) : t && JSON.stringify(form) !== JSON.stringify(formOf(t)))), [form, t, isNew]);
  if (failed) return <DocNotFound name="Delivery Trip" backTo="/admin/dispatch/delivery-trip" backLabel="Back to Delivery Trips" error={failed} onRetry={reload} />;
  if ((!isNew && !t) || !form || (changing && !options)) return <DocLoading name="Delivery Trip" />;

  const cancelled = t?.status === "cancelled";
  const submitted = t && ["scheduled", "in_transit", "completed"].includes(t.status);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setStop = (i, patch) => setForm((f) => ({ ...f, stops: f.stops.map((s, k) => (k === i ? { ...s, ...patch } : s)) }));
  const body = () => ({
    ...(isNew && options?.plantId ? { plantId: options.plantId } : {}),
    vehicleId: form.vehicleId || null, driverId: form.driverId || null, departureTime: isoOf(form.departureTime), totalDistance: numberOr(form.totalDistance),
    stops: form.stops.map((s) => ({ dispatchId: s.dispatchId || null, clientId: s.clientId || null, address: s.address, contact: s.contact, details: s.details, estimatedArrival: isoOf(s.estimatedArrival), distance: numberOr(s.distance) })),
  });
  const save = async () => {
    if (isNew) {
      const made = await act(() => apiClient.post("/delivery-trip", body()), { title: "Saved", message: "The Delivery Trip is saved as a draft" }, "Not saved");
      if (made?.data) navigate(`/admin/dispatch/delivery-trip/edit/${made.data._id}`, { replace: true });
    } else await act(() => apiClient.put(`/delivery-trip/${id}`, body()), { title: "Saved", message: `${t.number} saved: its dispatches carry its vehicle and driver` }, "Not saved");
  };
  const submit = () => act(() => apiClient.post(`/delivery-trip/${id}/submit`, {}), { title: "Scheduled", message: `${t.number} is submitted: tick each stop Visited once there` }, "Not submitted");
  const visit = (lineNo, visited) => act(() => apiClient.post(`/delivery-trip/${id}/stops/${lineNo}/visited`, { visited }), { title: visited ? "Visited" : "Not visited", message: `Stop ${lineNo} ${visited ? "ticked Visited" : "no longer visited"}` }, "Not saved");
  const cancel = async (reason) => {
    await act(() => apiClient.post(`/delivery-trip/${id}/cancel`, { reason }), { title: "Cancelled", message: `${t.number} is cancelled: its dispatches lost the trip` }, "Not cancelled", { rethrow: true });
    setCancelling(false);
  };
  const addDispatches = (rows) => setForm((f) => ({ ...f, stops: [...f.stops, ...rows.map((r) => ({ dispatchId: r._id, dispatchNo: r.number, challanNo: r.challanNo || "", dispatchStatus: r.status, clientId: r.clientId, clientName: r.clientName, address: r.shipToAddress || "", contact: "", details: "", estimatedArrival: "", distance: "" }))] }));
  const addStop = () => setForm((f) => ({ ...f, stops: [...f.stops, { dispatchId: "", dispatchNo: "", challanNo: "", dispatchStatus: "", clientId: "", clientName: "", address: "", contact: "", details: "", estimatedArrival: "", distance: "" }] }));
  const title = isNew ? "New Delivery Trip" : t.number;
  const headline = isNew ? { color: "blue", text: "A new trip: pick the vehicle, the driver and the departure time, then Get Dispatches for its stops." }
    : cancelled ? { color: "red", text: `Cancelled${t.cancelReason ? `: ${t.cancelReason}` : ""}.` }
      : t.status === "draft" ? { color: "orange", text: `Draft: ${t.stops.length} stop${t.stops.length === 1 ? "" : "s"}${t.driverName ? "" : ", no driver yet"}. Submit schedules it.` }
        : t.status === "completed" ? { color: "green", text: `Completed: every stop visited (${t.stops.length}).` }
          : { color: "orange", text: `${t.statusLabel}: ${t.stops.filter((s) => s.visited).length} of ${t.stops.length} stops visited. Leaves ${formatDateTime(t.departureTime)}.` };
  const box = (value, onChange, testId, props = {}) => <Input size="sm" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId} {...props} />;
  const dispatchLink = (s) => (s.dispatchNo ? <Link as={RouterLink} to="/admin/dispatch" state={{ search: s.challanNo || s.dispatchNo }} color="fg.link">{s.dispatchNo}</Link> : "");
  const primary = !mayWrite ? undefined
    : changing ? (isNew || dirty ? { label: "Save", onClick: save, isLoading: busy } : { label: "Submit", onClick: submit, isLoading: busy })
      : !editing && !cancelled ? { label: "Edit", onClick: () => navigate(`/admin/dispatch/delivery-trip/edit/${id}`) } : undefined;

  return (
    <Box bg="bg.subtle" minH="100%">
      <Helmet><title>{`${title} | Parthoffset`}</title></Helmet>
      <ErpPageHead title={title} indicator={t ? <span data-testid="dt-status"><IndicatorPill type="deliveryTrip" doc={t} /></span> : <IndicatorPill label="Not saved" color="orange" />}
        subtitle={t ? `${t.vehicle}${t.vehicleName ? ` (${t.vehicleName})` : ""}${t.driverName ? ` · ${t.driverName}` : ""} · ${formatDateTime(t.departureTime)}` : options?.plantName}
        primary={primary}
        secondary={changing && dirty && !isNew ? [{ label: "Undo changes", onClick: () => setForm(formOf(t)) }] : []}
        menus={editing && mayWrite && t && !cancelled ? [{ label: "Status", items: [{ label: draft ? "Cancel draft…" : "Cancel Delivery Trip…", danger: true, onClick: () => setCancelling(true) }] }] : []}
        busy={busy} />
      <Flex px={{ base: 3, md: 5 }} py={4} gap={5} direction={{ base: "column", lg: "row" }} align="flex-start">
        <Box flex="1" minW={0} maxW="1200px">
          <ErpCard mb={4} p={{ base: 3, md: 5 }}><ErpHeadline color={headline.color} testId="dt-headline">{headline.text}</ErpHeadline></ErpCard>
          <ErpCard>
            <ErpSection title="Delivery Trip">
              <ErpFields columns={[
                [
                  { label: "Vehicle", value: changing ? (
                    <Select size="sm" value={form.vehicleId} onChange={(e) => set("vehicleId", e.target.value)} data-testid="dt-vehicle" placeholder="Pick a vehicle">
                      {(options.vehicles || []).filter((v) => v.status === 1 || v._id === form.vehicleId).map((v) => <option key={v._id} value={v._id}>{`${v.licensePlate}${v.make || v.model ? ` (${[v.make, v.model].filter(Boolean).join(" ")})` : ""}`}</option>)}
                    </Select>
                  ) : t.vehicle },
                  { label: "Driver", value: changing ? (
                    <Select size="sm" value={form.driverId} onChange={(e) => set("driverId", e.target.value)} data-testid="dt-driver" placeholder="No driver yet">
                      {(options.drivers || []).filter((d) => d.driverStatus === "Active" || d._id === form.driverId).map((d) => <option key={d._id} value={d._id}>{`${d.fullName}${d.cellNumber ? ` · ${d.cellNumber}` : ""}`}</option>)}
                    </Select>
                  ) : t.driverName },
                  ...(!changing && t?.driverCell ? [{ label: "Driver's Cellphone", value: t.driverCell }] : []),
                ],
                [
                  { label: "Departure Time", value: changing ? box(form.departureTime, (v) => set("departureTime", v), "dt-departure", { type: "datetime-local", w: "14rem" }) : formatDateTime(t.departureTime) },
                  { label: "Total Estimated Distance (Km)", value: changing ? box(form.totalDistance, (v) => set("totalDistance", v), "dt-distance", { type: "number", min: 0, w: "9rem" }) : (t.totalDistance === null ? "" : formatNumber(t.totalDistance)) },
                  { label: "Plant", value: t?.plantName ?? options?.plantName },
                ],
              ]} />
            </ErpSection>
            <ErpSection title="Delivery Stops" right={changing ? (
              <Flex gap={3}>
                <Text as="button" type="button" fontSize="sm" color="fg.link" onClick={() => setGetting(true)} data-testid="dt-get">Get Dispatches</Text>
                <Text as="button" type="button" fontSize="sm" color="fg.link" onClick={addStop} data-testid="dt-add-stop">Add Stop</Text>
              </Flex>
            ) : null}>
              <ErpGrid testId="dt-stops" rows={form.stops.map((s, i) => ({ ...s, i, lineNo: i + 1, visited: t?.stops?.[i]?.visited ?? false }))} rowKey={(s) => `${s.i}`} empty="No stops yet" columns={[
                ...(submitted || (t && t.status === "cancelled") ? [{ key: "visited", label: "Visited", render: (s) => <Checkbox isChecked={s.visited} isDisabled={!editing || !mayWrite || !submitted || busy} onChange={(e) => visit(s.lineNo, e.target.checked)} data-testid={`dt-visited-${s.lineNo}`} /> }] : []),
                { key: "customer", label: "Customer", render: (s) => (changing && !s.dispatchId ? (
                  <Select size="sm" value={s.clientId} onChange={(e) => setStop(s.i, { clientId: e.target.value, clientName: (options.customers || []).find((c) => c._id === e.target.value)?.name || "" })} placeholder="-" minW="10rem">
                    {(options.customers || []).map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                  </Select>
                ) : s.clientName) },
                { key: "address", label: "Address", render: (s) => (changing ? box(s.address, (v) => setStop(s.i, { address: v }), `dt-address-${s.lineNo}`, { minW: "14rem" }) : <Text fontSize="sm" whiteSpace="pre-wrap">{s.address}</Text>) },
                { key: "dispatch", label: "Dispatch", render: (s) => <>{dispatchLink(s)}{s.dispatchStatus === "draft" && <Text fontSize="xs" color="indicator.red.fg">Draft</Text>}</> },
                { key: "contact", label: "Contact", render: (s) => (changing ? box(s.contact, (v) => setStop(s.i, { contact: v }), `dt-contact-${s.lineNo}`) : s.contact) },
                { key: "arrival", label: "Estimated Arrival", render: (s) => (changing ? box(s.estimatedArrival, (v) => setStop(s.i, { estimatedArrival: v }), `dt-arrival-${s.lineNo}`, { type: "datetime-local", w: "12rem" }) : (s.estimatedArrival ? formatDateTime(isoOf(s.estimatedArrival)) : "")) },
                { key: "distance", label: "Distance (Km)", isNumeric: true, render: (s) => (changing ? box(s.distance, (v) => setStop(s.i, { distance: v }), `dt-stop-distance-${s.lineNo}`, { type: "number", min: 0, w: "6rem" }) : s.distance) },
                { key: "details", label: "Details", render: (s) => (changing ? box(s.details, (v) => setStop(s.i, { details: v }), `dt-details-${s.lineNo}`) : s.details) },
                ...(changing ? [{ key: "remove", label: "", render: (s) => <Text as="button" type="button" fontSize="xs" color="indicator.red.fg" onClick={() => setForm((f) => ({ ...f, stops: f.stops.filter((_, k) => k !== s.i) }))} data-testid={`dt-remove-${s.lineNo}`}>Remove</Text> }] : []),
              ]} />
            </ErpSection>
          </ErpCard>
          {t && <ErpCard mt={4}><DocTimeline docId={id} testId="dt-activity" /></ErpCard>}
        </Box>
        {t && (
          <ErpSidebar side="right" testId="dt-connections" groups={[
            { label: "Dispatch", items: t.stops.filter((s) => s.dispatch).map((s) => ({ key: idOf(s.dispatch._id ?? s.dispatch.id), label: s.dispatch.number, sub: s.dispatch.challanNo ? `challan ${s.dispatch.challanNo}` : s.dispatch.status, to: "/admin/dispatch", state: { search: s.dispatch.challanNo || s.dispatch.number } })) },
          ]} />
        )}
      </Flex>
      <GetDispatches isOpen={getting} onClose={() => setGetting(false)} plantId={idOf(t?.plantId) || options?.plantId} tripId={id} have={form.stops.map((s) => s.dispatchId).filter(Boolean)} onAdd={addDispatches} />
      <ReasonDialog isOpen={cancelling} title={`Cancel ${t?.number}?`} prompt="Its dispatches lose the trip, its vehicle and its driver."
        placeholder="Why" confirmLabel="Cancel it" colorScheme="red" closeLabel="Keep it" onConfirm={cancel} onClose={() => setCancelling(false)} />
    </Box>
  );
}
