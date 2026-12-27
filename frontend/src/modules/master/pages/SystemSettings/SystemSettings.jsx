import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { Badge, FormControl, HStack, Input, Radio, RadioGroup, Table, Tbody, Td, Text, Th, Thead, Tr, VStack } from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import { CustomButton, CustomFormLabel, CustomMultiSelect, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";

const PATH = "/inventory/system-settings";
const FROM = { default: "Default", tenant: "All companies", company: "This company", plant: "This plant" };
const small = { height: "1.25rem", fontSize: "0.7rem" };

const levelId = (l) => `${l.companyId || ""}|${l.plantId || ""}`;
/** apiClient.get drops params: the query is part of the path */
const pathOf = (l) => {
  if (l.plantId) return `${PATH}?plantId=${encodeURIComponent(l.plantId)}`;
  if (l.companyId) return `${PATH}?companyId=${encodeURIComponent(l.companyId)}`;
  return `${PATH}?level=tenant`;
};

/** A list as its box shows it */
const listed = (v) => (Array.isArray(v) ? v.join(", ") : v ?? "");

/** A value in words, as the default is shown */
const wordsOf = (row, value) => {
  if (row.control === "yesNo") return value ? "Yes" : "No";
  if (row.control === "choice") return row.choices.find((c) => c.value === (value ?? ""))?.label ?? (value === null || value === undefined ? "None" : String(value));
  if (row.control === "form") return row.fields.map((f) => [f.label, listed(value?.[f.key])]).filter(([, v]) => v !== "").map(([label, v]) => `${label}: ${v}`).join("; ") || "None";
  if (row.control === "numberList") return value?.length ? value.join(", ") : "None";
  if (row.control === "multiPick") return value?.length ? value.map((v) => row.choices.find((c) => c.value === v)?.label ?? v).join(", ") : "None";
  return value === null || value === undefined || value === "" ? "None" : String(value);
};

/** What the box holds as the value sent: a number box's empty and a text's empty go to the server to answer */
const toSend = (row, draft) => {
  if (row.control === "form") {
    const out = { ...draft };
    for (const f of row.fields) {
      const v = draft?.[f.key];
      if (f.type === "list") out[f.key] = Array.isArray(v) ? v : String(v ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      else if (f.type === "number") out[f.key] = v === "" || v === null || v === undefined ? null : Number(v);
      else if (String(v ?? "").trim() === "") delete out[f.key];
    }
    return out;
  }
  if (row.control === "number") return draft === "" || draft === null ? null : Number(draft);
  if (row.control === "numberList") return Array.isArray(draft) ? draft : String(draft ?? "").split(",").map((x) => x.trim()).filter(Boolean).map(Number);
  if ((row.control === "text" || row.control === "choice") && row.nullable && draft === "") return null;
  return draft;
};

function Control({ row, draft, setDraft }) {
  const off = !row.canChange;
  if (row.control === "form") {
    return (
      <VStack alignItems="stretch" spacing={1}>
        {row.fields.map((f) => (
          <HStack key={f.key}>
            <Text fontSize="xs" color="gray.600" minW="11rem">{f.label}</Text>
            <Input size="sm" type={f.type === "number" ? "number" : "text"} aria-label={f.label} isDisabled={off} value={listed(draft?.[f.key])} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} />
          </HStack>
        ))}
      </VStack>
    );
  }
  if (row.control === "choice") {
    return (
      <CustomSelect isReadOnly={off} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} aria-label={row.label}>
        {row.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
      </CustomSelect>
    );
  }
  if (row.control === "yesNo") {
    return (
      <RadioGroup size="sm" isDisabled={off} value={draft ? "yes" : "no"} onChange={(v) => setDraft(v === "yes")}>
        <HStack><Radio value="yes">Yes</Radio><Radio value="no">No</Radio></HStack>
      </RadioGroup>
    );
  }
  if (row.control === "numberList") {
    return <Input size="sm" aria-label={row.label} isDisabled={off} placeholder="e.g. 30, 60, 90" value={Array.isArray(draft) ? draft.join(", ") : draft ?? ""} onChange={(e) => setDraft(e.target.value)} />;
  }
  if (row.control === "multiPick") {
    return <CustomMultiSelect hideSelectAll isReadOnly={off} isdisabled={off} placeholder="None" options={row.choices} value={draft} onChange={setDraft} />;
  }
  if (row.control === "number") {
    return (
      <HStack>
        <Input size="sm" type="number" maxW="8rem" aria-label={row.label} isDisabled={off} min={row.min} max={row.max} step={row.whole ? 1 : "any"} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} />
        <Text fontSize="xs" color="gray.500" whiteSpace="nowrap">{row.min} to {row.max}</Text>
      </HStack>
    );
  }
  return <Input size="sm" aria-label={row.label} isDisabled={off} value={draft ?? ""} onChange={(e) => setDraft(e.target.value)} />;
}

function SettingRow({ row, onSave, onClear }) {
  const [draft, setDraft] = useState(row.value);
  const [saving, setSaving] = useState(false);
  const changed = JSON.stringify(toSend(row, draft)) !== JSON.stringify(row.value);

  const save = async () => {
    setSaving(true);
    await onSave(row, toSend(row, draft));
    setSaving(false);
  };

  return (
    <Tr data-testid={`setting-${row.key}`}>
      <Td maxW="26rem" whiteSpace="normal">
        <Text fontSize="sm">{row.label}</Text>
        {row.setUnder && <Text fontSize="xs" color="gray.500">Set under {row.setUnder}.</Text>}
        {row.notYetActedOn && <Text fontSize="xs" color="orange.600">Saved, but nothing in the system acts on this yet.</Text>}
      </Td>
      <Td minW="16rem"><Control row={row} draft={draft} setDraft={setDraft} /></Td>
      <Td whiteSpace="normal" data-testid="default"><Text fontSize="sm">{wordsOf(row, row.default)}</Text></Td>
      <Td><Badge colorScheme={row.from === "default" ? "gray" : "blue"} data-testid="from">{FROM[row.from]}</Badge></Td>
      <Td>
        <HStack>
          {row.canChange && <CustomButton variant="outline" style={small} isDisabled={!changed} isLoading={saving} onClick={save}>Save</CustomButton>}
          {row.clearable && <CustomButton variant="outline" style={small} isDisabled={saving} onClick={async () => { const fresh = await onClear(row); if (fresh) setDraft(fresh.value); }}>Clear</CustomButton>}
        </HStack>
      </Td>
    </Tr>
  );
}

/** The factory's settings, for all companies, a company or a plant, each with the control its value calls for */
export default function SystemSettings() {
  const { showSuccess, showError } = useCustomToast();
  const [page, setPage] = useState(null);
  // Another level on its way: the rows still shown are the old level's, so nothing is typed into them meanwhile
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (level) => {
    setLoading(true);
    try {
      const res = await apiClient.get(level ? pathOf(level) : PATH);
      setPage(res.data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the settings");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async (row, value) => {
    try {
      const { companyId, plantId } = page.level;
      const res = await apiClient.put(`${PATH}/${encodeURIComponent(row.key)}`, { value, companyId, plantId });
      showSuccess("Saved", `Saved for ${page.level.label}`);
      setPage((p) => ({ ...p, settings: p.settings.map((s) => (s.key === row.key ? res.data : s)) }));
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the setting");
    }
  };

  const clear = async (row) => {
    try {
      const { companyId, plantId } = page.level;
      const query = new URLSearchParams({ ...(companyId ? { companyId } : {}), ...(plantId ? { plantId } : {}) }).toString();
      const res = await apiClient.delete(`${PATH}/${encodeURIComponent(row.key)}${query ? `?${query}` : ""}`);
      showSuccess("Cleared", `${page.level.label} no longer sets this`);
      setPage((p) => ({ ...p, settings: p.settings.map((s) => (s.key === row.key ? res.data : s)) }));
      return res.data;
    } catch (err) {
      showError("Not cleared", err.response?.data?.message || err.message || "Could not clear the setting");
      return null;
    }
  };

  const groups = [...new Set((page?.settings ?? []).map((s) => s.group))];

  return (
    <>
      <Helmet><title>System Settings | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
            <Text fontSize="sm" color="gray.600">A value set for a plant comes before its company&apos;s, which comes before the one for all companies, which comes before the default.</Text>
            {page && (
              <>
                <FormControl maxW="24rem" data-testid="level">
                  <CustomFormLabel>Settings for</CustomFormLabel>
                  <CustomSelect value={levelId(page.level)} onChange={(e) => load(page.levels.find((l) => levelId(l) === e.target.value))}>
                    {page.levels.map((l) => <option key={levelId(l)} value={levelId(l)}>{l.label}</option>)}
                  </CustomSelect>
                </FormControl>
                {!page.mayChange && <Text fontSize="sm" color="orange.600">You can see these settings but not change them here.</Text>}
                {groups.map((group) => (
                  <VStack key={group} w="100%" alignItems="flex-start" spacing={1}>
                    <Text fontSize="sm" fontWeight="semibold">{group}</Text>
                    <Table size="sm">
                      <Thead><Tr>{["Setting", "Value", "Default", "Comes from", ""].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
                      <Tbody>
                        {page.settings.filter((s) => s.group === group).map((row) => <SettingRow key={`${levelId(page.level)}:${row.key}`} row={loading ? { ...row, canChange: false } : row} onSave={save} onClear={clear} />)}
                      </Tbody>
                    </Table>
                  </VStack>
                ))}
              </>
            )}
          </VStack>
        </SectionLayout>
      </FormLayout>
    </>
  );
}
