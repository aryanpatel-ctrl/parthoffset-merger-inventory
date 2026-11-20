/**
 * Status buttons of an inventory list (GRN, Quality Check, gate entry, purchase return, debit note, material issue,
 * stock transfer, stock adjustment), the same look and behaviour as the MR / RFQ / PO / Quotation Review lists: one
 * button per status right after the search bar with its count, the chosen one solid; clicking it again shows all.
 * The views are STATUS_VIEWS in ../listConfigs; the choice lives in the URL (?view=), so Back / reload keeps it.
 *
 *   const sv = useStatusView("grn", { onChange: () => setSelectedRows([]) });   // ../hooks/useStatusView
 *   <ListingLayout key={sv.activeView || "all"} url={sv.url} preFilters={sv.preFilters}
 *     extraButtons={<StatusViewButtons {...sv} />} … />
 */
import StatusTabs from "../../../shared/list/StatusTabs";
import { statusViewCount } from "../listConfigs";

/** In the ArtWork list's tab look since 2026-11-18 (StatusTabs) */
export default function StatusViewButtons({ views, label, activeView, changeView, counts }) {
  return (
    <StatusTabs label={label} active={activeView} onChange={changeView}
      tabs={views.map((view) => ({ key: view.key, label: view.label, count: statusViewCount(view, counts) }))} />
  );
}
