import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Box, HStack, Input, Skeleton, Text } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { usePermission } from "../../../../hooks/usePermission";
import { ReasonDialog } from "../../../../shared/doc";
import { useDocAction } from "../../../../shared/doc/useFlowDoc";
import { ErpCard, ErpGrid, ErpPageHead, ErpSection } from "../../../../shared/erp";
import FieldsDialog from "../../../manufacturing/components/FieldsDialog";
import useInventoryEnums from "../../../inventory/hooks/useInventoryEnums";

const PATH = "/inventory/unit-conversions";
const idOf = (r) => r?._id ?? r?.id;
const link = { as: "button", type: "button", fontSize: "xs", color: "fg.link" };

/**
 * Master › Unit Conversions (ERPNext: UOM Conversion Factor): the company's conversions between two units, 1 from =
 * factor × to (1 g = 0.001 Kg). An item converts by its own units first (its purchase units); one without reads these,
 * either way round. Add one, change its factor, or remove it (what documents hold stays). Rights: the units' own
 */
export default function UnitConversions() {
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("unit_create");
  const mayChange = hasPermission("unit_update");
  const { options } = useInventoryEnums();
  const units = options("units");
  const { busy, act } = useDocAction();
  const [rows, setRows] = useState(null);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const read = useCallback(() => {
    apiClient.get(`${PATH}?search=${encodeURIComponent(search)}`).then((res) => setRows(res.data ?? [])).catch(() => setRows([]));
  }, [search]);
  useEffect(() => { read(); }, [read]);

  const add = async (v) => {
    if (await act(() => apiClient.post(PATH, { from: v.from, to: v.to, factor: Number(v.factor) }), { title: "Conversion added", message: `1 ${v.from} = ${v.factor} ${v.to}` }, "Not added")) {
      setAdding(false);
      read();
    }
  };
  const change = async (v) => {
    const r = editing;
    if (await act(() => apiClient.put(`${PATH}/${idOf(r)}`, { factor: Number(v.factor) }), { title: "Conversion saved", message: `1 ${r.from} = ${v.factor} ${r.to}` }, "Not saved")) {
      setEditing(null);
      read();
    }
  };
  const remove = async (reason) => {
    const r = removing;
    await act(() => apiClient.delete(`${PATH}/${idOf(r)}`, { body: JSON.stringify({ reason }) }), { title: "Conversion removed", message: `${r.from} to ${r.to} is no longer converted for items without their own` }, "Not removed", { rethrow: true });
    setRemoving(null);
    read();
  };
  const unitOptions = units.map((u) => [u.value, u.label]);

  return (
    <Box bg="bg.subtle" minH="100%" data-testid="unit-conversions">
      <Helmet><title>Unit Conversions | Parthoffset</title></Helmet>
      <ErpPageHead listPage title="Unit Conversions" subtitle="For an item with no conversion of its own: 1 g = 0.001 Kg"
        primary={mayAdd ? { label: "Add Conversion", onClick: () => setAdding(true) } : undefined} busy={busy} />
      <Box px={{ base: 3, md: 5 }} py={4}>
        {!rows ? <Skeleton h="120px" /> : (
          <ErpCard>
            <ErpSection title="Conversions" right={(
              <Input size="sm" maxW="14rem" placeholder="Search a unit" aria-label="Search a unit" value={search} onChange={(e) => setSearch(e.target.value)} />
            )}>
              <ErpGrid testId="unit-conversions-grid" rows={rows} rowKey={(r) => idOf(r)} empty="No conversions yet" columns={[
                { key: "from", label: "From", render: (r) => <Text as="span" fontWeight="medium">1 {r.from}</Text> },
                { key: "factor", label: "Equals", isNumeric: true, render: (r) => r.factor },
                { key: "to", label: "To", render: (r) => r.to },
                { key: "back", label: "The other way", render: (r) => <Text as="span" fontSize="xs" color="fg.subtle">1 {r.to} = {Number((1 / r.factor).toPrecision(10))} {r.from}</Text> },
                { key: "act", label: "", render: (r) => (mayChange ? (
                  <HStack spacing={3} justify="end">
                    <Text {...link} onClick={() => setEditing(r)}>Edit</Text>
                    <Text {...link} color="indicator.red.fg" onClick={() => setRemoving(r)}>Remove…</Text>
                  </HStack>
                ) : "") },
              ]} />
            </ErpSection>
          </ErpCard>
        )}
      </Box>
      <FieldsDialog isOpen={adding} onClose={() => setAdding(false)} title="Add Conversion" testId="unit-conversion-add" busy={busy} saveLabel="Add"
        prompt="1 of the first unit equals the factor of the second. An item's own conversion still comes first."
        initial={{ from: "", to: "", factor: "" }}
        fields={[
          { key: "from", label: "From unit", type: "select", required: true, options: unitOptions },
          { key: "to", label: "To unit", type: "select", required: true, options: unitOptions },
          { key: "factor", label: "Factor (how many of the second make 1 of the first)", type: "number", min: 0, required: true },
        ]}
        check={(v) => (v.from && v.from === v.to ? "Choose two different units" : Number(v.factor) > 0 ? "" : "The factor is above 0")} onSave={add} />
      <FieldsDialog isOpen={!!editing} onClose={() => setEditing(null)} title={editing ? `${editing.from} to ${editing.to}` : ""} testId="unit-conversion-edit" busy={busy}
        prompt="The units stay; for other units, add a new conversion."
        initial={{ factor: editing ? String(editing.factor) : "" }}
        fields={[{ key: "factor", label: `Factor (how many ${editing?.to ?? ""} make 1 ${editing?.from ?? ""})`, type: "number", min: 0, required: true }]}
        check={(v) => (Number(v.factor) > 0 ? "" : "The factor is above 0")} onSave={change} />
      <ReasonDialog isOpen={!!removing} title={`Remove ${removing?.from} to ${removing?.to}?`} prompt="Items without a conversion of their own are no longer converted between the two. What documents hold stays."
        placeholder="Why (e.g. entered by mistake)" confirmLabel="Remove" colorScheme="red" closeLabel="Keep it" onConfirm={remove} onClose={() => setRemoving(null)} />
    </Box>
  );
}
