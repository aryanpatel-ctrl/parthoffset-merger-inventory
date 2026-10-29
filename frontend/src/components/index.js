/**
 * Components barrel export
 * Centralized export for all shared components
 *
 * Usage:
 * import { Button, Input, Modal } from '../components';
 * import { FormLabel, PasswordFields } from '../components';
 * import { ErrorBoundary, AlertDialog } from '../components';
 * import { MasterLayout, PageHeader } from '../components';
 *
 * Or import from specific categories:
 * import { Button, Table } from '../components/common';
 * import { FormLabel } from '../components/forms';
 */

// Re-export all from categories
export * from './common';
export * from './forms';
export * from './feedback';
export * from './layout';
