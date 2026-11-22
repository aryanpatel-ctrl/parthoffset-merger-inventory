import { StatusTabs } from "../../modules/manufacturing/components/JobSheetParts";

/**
 * The Active | Inactive tabs of a master list (the same tabs as Machine): Active the records in use, Inactive the ones
 * deactivated (they can be activated again from the Inactive tab).
 *
 * <ListingLayout status={tab === "inactive" ? "deleted" : "all"} extraButtons={<ActiveInactiveTabs tab={tab} onTab={setTab} testId="client-tabs" />} />
 */
export const ACTIVE_INACTIVE_TABS = {
  active: { label: "Active", color: "#1BC5BD", statuses: [1] },
  inactive: { label: "Inactive", color: "#4A5568", statuses: [0] },
};

export default function ActiveInactiveTabs({ tab, onTab, testId }) {
  return <StatusTabs tabs={ACTIVE_INACTIVE_TABS} tab={tab} onTab={onTab} testId={testId} />;
}
