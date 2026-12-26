import { useCallback, useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import { FormControl, SimpleGrid, Text, VStack } from "@chakra-ui/react";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";

const PATH = "/inventory/settings/process-inks";
const COLOURS = [["c", "Cyan"], ["m", "Magenta"], ["y", "Yellow"], ["k", "Black"]];

/**
 * Which ink item each process colour is, per plant (setting production.process_inks). A Job Card's demand asks these inks
 * for the colours it prints; a colour left empty is said on the Job Sheet and when the MR is raised
 */
export default function ProcessInks() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayChange = hasPermission("inventorySettings_update");
  const [page, setPage] = useState(null);
  const [colours, setColours] = useState({});
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (plantId) => {
    try {
      const res = await apiClient.get(plantId ? `${PATH}?plantId=${encodeURIComponent(plantId)}` : PATH);
      setPage(res.data);
      setColours(res.data.colours);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the process inks");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      await apiClient.put(PATH, { plantId: page.plantId, colours });
      showSuccess("Saved", "Process inks saved");
      await load(page.plantId);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not save the process inks");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Helmet><title>Process Inks | Parthoffset</title></Helmet>
      <FormLayout>
        <SectionLayout>
          <VStack w="100%" alignItems="flex-start" spacing={3}>
          <Text fontSize="sm" color="gray.600">
            The ink item for each process colour. A Job Plan&apos;s material demand asks these inks for the colours it prints.
          </Text>
          {page && (
            <>
              {page.plants.length > 1 && (
                <FormControl maxW="24rem">
                  <CustomFormLabel>Plant</CustomFormLabel>
                  <CustomSelect value={page.plantId} onChange={(e) => load(e.target.value)}>
                    {page.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                  </CustomSelect>
                </FormControl>
              )}
              <SimpleGrid w="100%" maxW="56rem" columns={{ base: 1, md: 2 }} spacing={3}>
                {COLOURS.map(([key, label]) => (
                  <FormControl key={key} data-testid={`ink-${key}`}>
                    <CustomFormLabel>{label}</CustomFormLabel>
                    <CustomSelect
                      isSearchable
                      isReadOnly={!mayChange}
                      placeholder="No ink set"
                      value={colours[key] || ""}
                      onChange={(e) => setColours((prev) => ({ ...prev, [key]: e.target.value || null }))}
                    >
                      {page.inks.map((i) => <option key={i._id} value={i._id}>{`${i.name}${i.code ? ` (${i.code})` : ""}`}</option>)}
                    </CustomSelect>
                  </FormControl>
                ))}
              </SimpleGrid>
            </>
          )}
          </VStack>
        </SectionLayout>
        {mayChange && page && (
          <ButtonsLayout>
            <CustomButton onClick={save} isLoading={saving} style={{ height: "1.5rem", fontSize: "0.75rem" }}>Save</CustomButton>
          </ButtonsLayout>
        )}
      </FormLayout>
    </>
  );
}
