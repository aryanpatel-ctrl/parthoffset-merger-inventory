/**
 * Document page kit: the ERPNext-style UI standard (frontend/docs/ui-standard.md), app-wide.
 * First user: Material Requisition (modules/inventory/pages/MaterialRequisitionDoc.jsx); the other inventory
 * documents move to it in the rollout (§8).
 *
 *   statusRegistry.js  labels + colours of every status (getIndicator, statusOptions, urgencyOf)   pure
 *   format.js          numbers, quantities, dates, relative time, plurals                        pure
 *   DocPage            shell: sticky head + notice + tabs + side panel + activity, mod+S, unsaved-changes guard
 *   DocHeader          title, one status pill, Create ▾ groups, ⋯ menu, secondary, Actions ▾, primary
 *   StatusIndicator    the one status pill (head: with dot; list: without)
 *   NoticeLine         the one-sentence notice under the head
 *   DocTabs            tabs kept in ?tab=, no bar for a single tab
 *   FieldSection       section with optional head and divider
 *   FieldGrid          header fields: read = label + plain text (empty hidden, or emptyText), edit = inputs
 *   ItemsGrid          the child table (read / edit, row detail, add / delete rows, one error line)
 *   ConnectionsPanel   linked documents with counts and "+"
 *   DocSidePanel       created / submitted / approved ... by whom, when (MetaLines below lg)
 *   ActivityFeed       activity log: one relative time per entry, grouped field changes
 *   DocNotFound        "<Document> not found" + Back to the list (unknown / malformed / other-type id)
 *   ProgressBar        a quantity as one bar of parts (received / in process / lost), with the same figures in words
 *   progress.js        the bar's arithmetic (progressOf, progressWords)                                    pure
 *   docNames.js        model names in words ("PurchaseOrder not found" -> "Purchase Order not found")     pure
 *
 * Pure modules use explicit ".js" import paths so node smoke tests (npm run test:mr-ui) can load them.
 */
export { default as DocPage } from "./DocPage";
export { default as DocHeader, shortcutLabel } from "./DocHeader";
export { default as StatusIndicator } from "./StatusIndicator";
export { default as NoticeLine } from "./NoticeLine";
export { default as DocTabs } from "./DocTabs";
export { default as FieldSection } from "./FieldSection";
export { default as FieldGrid } from "./FieldGrid";
export { default as ItemsGrid } from "./ItemsGrid";
export { default as ConnectionsPanel } from "./ConnectionsPanel";
export { default as DocSidePanel, MetaLines } from "./DocSidePanel";
export { default as ActivityFeed } from "./ActivityFeed";
export { default as DocNotFound } from "./DocNotFound";
export * from "./docNames.js";
export * from "./statusRegistry.js";
export * from "./format.js";
export { default as ReasonDialog } from "./ReasonDialog";
export { default as FactsRow } from "./FactsRow";
export { default as DocLoading } from "./DocLoading";
export { default as ProgressBar } from "./ProgressBar";
export * from "./progress.js";
