import { useEffect, useState } from "react";
import { Helmet } from "react-helmet";
import {
  Box, FormControl, HStack, Modal, ModalBody, ModalCloseButton, ModalContent, ModalFooter, ModalHeader, ModalOverlay,
  SimpleGrid, Text, VStack,
} from "@chakra-ui/react";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { CustomButton, CustomFormLabel, CustomSelect } from "../../../../shared/components/forms";
import apiClient from "../../../../api/client";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import { usePermission } from "../../../../hooks/usePermission";
import { StatusBadge, StatusTabs } from "../../../../shared/list/StatusParts";
import RoutingView from "./RoutingView";
import CustomAlertDialog from "../../../../Admin/components/CustomAlertDialog";
import { forOf, PATH, REQUIRED, WHEN_ASKED } from "./routingShared";

const small = { height: "1.25rem", fontSize: "0.7rem" };
const stepButton = { ...small, flexShrink: 0, padding: "0 0.5rem" };
const main = { height: "1.5rem", fontSize: "0.75rem" };
/** The tabs (owner 2026-11-17: the Job Sheet Preparation list on the Setup masters; the Inactive tab in place of Show inactive) */
const TABS = {
  all: { label: "All", color: "#275B9B", statuses: ["active", "inactive"] },
  active: { label: "Active", color: "#1BC5BD", statuses: ["active"] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: ["inactive"] },
};
const stateOf = (r) => (r.status === 1 ? "active" : "inactive");
const moved = (list, i, by) => {
  const out = [...list];
  [out[i], out[i + by]] = [out[i + by], out[i]];
  return out;
};
/** A step to save: what the form changes, and any work centre the routing already had */
const stepOf = (s) => ({ operation: s.operation, required: s.required, workCentreId: s.workCentreId || null, mayRunOutside: !!s.mayRunOutside });

/**
 * Which operations a category's or product's jobs run through, when they differ from the plant's standard routing, in
 * what order and whether each is required or only when the SOB asks. The standard routing is only shown here: what runs
 * each process and where is the Process Master's. The Job Sheet Preparation list (owner 2026-11-17): the search box, the
 * tabs, and each row's Actions: View (the routing and its steps, read only) and Edit (its steps, in the form);
 * Deactivate / Activate beside them. A standard routing's row is only viewed
 */
export default function Routings() {
  const { showSuccess, showError } = useCustomToast();
  const { hasPermission } = usePermission();
  const mayAdd = hasPermission("routing_create");
  const mayChange = hasPermission("routing_update");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [tab, setTab] = useState("active");
  const [reload, setReload] = useState(0);
  const [options, setOptions] = useState({ plants: [], mainPlantId: null, operations: [], categories: [] });
  const [products, setProducts] = useState([]);
  const [standards, setStandards] = useState([]);
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiClient.get(`${PATH}/options`).then((res) => setOptions(res.data)).catch((err) => showError("Error", err.response?.data?.message || err.message || "Could not load the lists"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async (action, words) => {
    setSaving(true);
    try {
      await action();
      showSuccess("Saved", words);
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      showError("Not saved", err.response?.data?.message || err.message || "Could not save the routing");
    } finally {
      setSaving(false);
    }
  };
  const save = () => {
    const steps = form.steps.map(stepOf);
    if (form.id) return send(() => apiClient.put(`${PATH}/${form.id}`, { steps }), `Routing of ${form.title} saved`);
    const body = { plantId: form.plantId || null, categoryId: form.categoryId || null, productId: form.productId || null, steps };
    return send(() => apiClient.post(PATH, body), "Routing saved");
  };
  // Made inactive with a reason from Master › Reasons (record cancelled); made active again with none
  const setStatus = (r, status, reason) => send(() => apiClient.post(`${PATH}/${r._id}/status`, { status, ...(reason ? { reason } : {}) }), `Routing of ${forOf(r)} ${status ? "is active" : "is inactive"}`);

  /** A new override starts from its plant's standard steps: the operations and when they run, never where */
  const standardSteps = (plantId, list = standards) => (list.find((r) => r.plantId === plantId)?.steps || []).map((s) => ({ operation: s.operation, required: s.required }));
  /** Add: the plants' standard routings read as they are now (the active ones), then the form from the main plant's */
  const openAdd = async () => {
    let list = [];
    let mainPlantId = options.mainPlantId;
    try {
      // Create pressed before the page's lists came: read first, else the form opens with no plant and no steps
      if (!mainPlantId) {
        const lists = (await apiClient.get(`${PATH}/options`)).data;
        setOptions(lists);
        mainPlantId = lists.mainPlantId;
      }
      list = (await apiClient.get(PATH)).data.filter((r) => r.standard);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the standard routings");
    }
    setStandards(list);
    setProducts([]);
    setForm({ plantId: mainPlantId || "", categoryId: "", productId: "", steps: standardSteps(mainPlantId, list) });
  };

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const setStep = (i, value) => setForm((f) => ({ ...f, steps: f.steps.map((s, n) => (n === i ? { ...s, ...value } : s)) }));
  const chooseCategory = async (categoryId) => {
    setForm((f) => ({ ...f, categoryId, productId: "" }));
    setProducts([]);
    if (!categoryId) return;
    try {
      setProducts((await apiClient.get(`${PATH}/products?categoryId=${categoryId}`)).data);
    } catch (err) {
      showError("Error", err.response?.data?.message || err.message || "Could not load the products");
    }
  };

  return (
    <>
      <Helmet><title>Process Route | Parthoffset</title></Helmet>
      <ListingLayout
        url={PATH}
        jobSheetStyle
        searchFields={["plantName", "categoryName", "productName"]}
        preFilters={{ routingStatus: { $in: TABS[tab].statuses } }}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        status="all"
        reload={reload}
        columns={[
          { name: "For", value: "categoryName", render: (r) => <Text as="span" data-testid={r.standard ? "standard-routing-row" : undefined}>{forOf(r)}</Text> },
          { name: "Plant", value: "plantName", render: (r) => r.plantName || "-" },
          {
            name: "Operations", value: "steps", sortValue: null,
            render: (r) => <Text as="span" noOfLines={2} maxW="32rem" whiteSpace="normal">{r.steps.map((s) => (s.required ? s.label : `${s.label} (if asked)`)).join(", ")}</Text>,
          },
          { name: "Routing Status", value: "status", render: (r) => <StatusBadge tabs={TABS} status={stateOf(r)} /> },
        ]}
        extraButtons={<StatusTabs tabs={TABS} tab={tab} onTab={setTab} testId="routings-tabs" />}
        createPermission={mayAdd}
        onCreateClick={openAdd}
        updatePermission={mayChange}
        onEditClick={(r) => setForm({ id: r._id, title: forOf(r), steps: r.steps })}
        // The standard routing is the Process Master's: viewed here, never changed
        disableEditCondition={(r) => r.standard}
        deletePermission={false}
        viewPermission
        ViewComponent={RoutingView}
        actionsWidth={mayChange ? "160px" : null}
        renderExtraActions={mayChange ? (r) => (r.standard ? null : r.status === 1 ? (
          <CustomAlertDialog
            button={<CustomButton variant="outline" style={small} isDisabled={saving}>Deactivate</CustomButton>}
            title={`Deactivate the routing of ${forOf(r)}`}
            description={`New jobs of ${forOf(r)} will no longer take this routing. Jobs already made keep theirs.`}
            confirmFunction={(reason) => setStatus(r, 0, reason)}
            confirmButton="Deactivate"
            cancelButton="Close"
            moduleName="routing"
            deactivating
            confirmColorScheme="blue"
          />
        ) : (
          <CustomButton variant="outline" style={small} isDisabled={saving} onClick={() => setStatus(r, 1)}>Activate</CustomButton>
        )) : null}
        moduleName="routings"
      />

      <Modal isOpen={!!form} onClose={() => setForm(null)} size="3xl" scrollBehavior="inside">
        <ModalOverlay />
        {form && (
          <ModalContent>
            <ModalHeader fontSize="md">{form.id ? `Change routing of ${form.title}` : "Add routing"}</ModalHeader>
            <ModalCloseButton isDisabled={saving} />
            <ModalBody>
              <Text fontSize="sm" color="gray.600" mb={3}>
                A job takes its product&apos;s routing, else its category&apos;s, else the plant&apos;s standard one. An operation its SOB asks that the routing lacks stops the job&apos;s release.
                Which machine or job worker runs a process, and where it normally runs, is set in the Process Master.
              </Text>
              {!form.id && (
                <SimpleGrid columns={options.plants.length > 1 ? 3 : 2} spacing={3} mb={3}>
                  {options.plants.length > 1 && (
                    <FormControl>
                      <CustomFormLabel>Plant</CustomFormLabel>
                      <CustomSelect value={form.plantId} onChange={(e) => setForm((f) => ({ ...f, plantId: e.target.value, steps: standardSteps(e.target.value) }))}>
                        {options.plants.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                      </CustomSelect>
                    </FormControl>
                  )}
                  <FormControl>
                    <CustomFormLabel>Category</CustomFormLabel>
                    <CustomSelect value={form.categoryId} placeholder="Choose the category" isSearchable onChange={(e) => chooseCategory(e.target.value)}>
                      {options.categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                  <FormControl>
                    <CustomFormLabel>Product</CustomFormLabel>
                    <CustomSelect value={form.productId} isSearchable isDisabled={!form.categoryId} onChange={(e) => set("productId", e.target.value)}>
                      <option value="">The whole category</option>
                      {products.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                    </CustomSelect>
                  </FormControl>
                </SimpleGrid>
              )}
              <VStack alignItems="stretch" spacing={2}>
                <CustomFormLabel>Operations, in order</CustomFormLabel>
                {form.steps.map((s, i) => (
                  <HStack key={i} data-testid={`step-${i + 1}`}>
                    <Text fontSize="xs" w="1rem">{i + 1}</Text>
                    <Box w="12rem" flexShrink={0}>
                      <CustomSelect value={s.operation} placeholder="Choose the operation" onChange={(e) => setStep(i, { operation: e.target.value })}>
                        {options.operations.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                      </CustomSelect>
                    </Box>
                    <CustomButton variant="outline" style={{ ...stepButton, minWidth: "8rem" }} aria-label={`Step ${i + 1} runs`} onClick={() => setStep(i, { required: !s.required })}>{s.required ? REQUIRED : WHEN_ASKED}</CustomButton>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === 0} onClick={() => set("steps", moved(form.steps, i, -1))}>Up</CustomButton>
                    <CustomButton variant="outline" style={stepButton} isDisabled={i === form.steps.length - 1} onClick={() => set("steps", moved(form.steps, i, 1))}>Down</CustomButton>
                    <CustomButton variant="outline" style={stepButton} onClick={() => set("steps", form.steps.filter((_, n) => n !== i))}>Remove</CustomButton>
                    {s.operation && <Text fontSize="xs" color="gray.500" noOfLines={1}>Asked: {options.operations.find((o) => o.code === s.operation)?.askedWhen}</Text>}
                  </HStack>
                ))}
                <HStack><CustomButton variant="outline" style={small} onClick={() => set("steps", [...form.steps, { operation: "", required: false }])}>Add step</CustomButton></HStack>
              </VStack>
            </ModalBody>
            <ModalFooter><CustomButton onClick={save} isLoading={saving} style={main}>Save</CustomButton></ModalFooter>
          </ModalContent>
        )}
      </Modal>
    </>
  );
}
