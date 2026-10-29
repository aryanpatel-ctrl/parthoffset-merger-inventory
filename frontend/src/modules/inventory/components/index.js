/**
 * Inventory Module Components
 * Reusable UI components for inventory document workflows
 */

// Status Flow Components (Phase 1-2)
export { default as StatusFlowStepper } from './StatusFlowStepper';
export { getStepForStatus, STATUS_CONFIGS, DEFAULT_STEPS } from '../utils/stepView.js';
export { default as StepBar, StepViewingLine, DiscardStepDialog } from './StepBar';
export { default as StatusTimeline } from './StatusTimeline';
export { default as DocumentInfoCard } from './DocumentInfoCard';
export { default as DocumentHistorySection } from './DocumentHistorySection';

// KPI Components (Phase 3)
export { default as KPICard } from './KPICard';
export { default as KPIGrid } from './KPIGrid';

// RFQ Flow Components (Phase 4)
export { default as QuoteEntryModal } from './QuoteEntryModal';
export { default as QuoteComparisonTable } from './QuoteComparisonTable';
export { default as SupplierResponsesPanel } from './SupplierResponsesPanel';
export { default as SendRfqDialog } from './SendRfqDialog';
export { default as SendPoDialog } from './SendPoDialog';
export { default as PoSupplierPanel } from './PoSupplierPanel';

// PO Components (Phase 5)
export { default as POSummaryBox } from './POSummaryBox';

// Review (Inventory > Review)
export { default as ReviewDecisionDialog } from './ReviewDecisionDialog';

// Activity timeline (MR, RFQ)
export { default as ActivityTimeline } from './ActivityTimeline';

// Document lifecycle (cancel with a reason, PO short close)
export { default as ReasonDialog } from './ReasonDialog';
export { default as RejectedReviewDialog } from './RejectedReviewDialog';
export { default as RfqFallbackPanel } from './RfqFallbackPanel';
export { default as DeliveryScheduleEditor } from './DeliveryScheduleEditor';
export { default as ShortCloseDialog } from './ShortCloseDialog';
