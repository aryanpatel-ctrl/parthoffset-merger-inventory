/**
 * Form Components
 * Re-exports form-related components for organized imports
 *
 * Usage: import { FormLabel, FormHelperText, PasswordFields } from '../../components/forms';
 */

// Date input components
export { default as DateInputField } from './DateInputField';
export { default as DateRangeFilter, validateDateRange, buildDateFilters } from './DateRangeFilter';

// Form labels and helpers (from shared)
export { default as FormLabel } from '../../shared/components/forms/CustomFormLabel';
export { default as CustomFormLabel } from '../../shared/components/forms/CustomFormLabel';
export { default as FormHelperText } from '../../shared/components/forms/CustomFormHelperText';
export { default as CustomFormHelperText } from '../../shared/components/forms/CustomFormHelperText';

// Password fields
export { default as PasswordFields } from '../../Admin/components/PasswordFields';

// Editable input
export { default as EditableInput } from '../../Admin/components/EditableInputComponent';
export { default as EditableInputComponent } from '../../Admin/components/EditableInputComponent';

// Status select
export { default as StatusSelect } from '../../Admin/components/StatusSelect';

// Address component
export { default as AddressComponent } from '../../Admin/components/AddressComponent';

// Rich text editor
export { default as RichTextEditor } from '../../Admin/components/RichTextEditor';

// Import CSV
export { default as ImportCSV } from '../../Admin/components/ImportCSV';

// Category checkbox
export { default as CategoryCheckbox } from '../../Admin/components/CategoryIndeterminateCheckBox';
export { default as CategoryIndeterminateCheckBox } from '../../Admin/components/CategoryIndeterminateCheckBox';

// Permission management
export { default as ManagePermissions } from '../../Admin/components/ManagePermissions';

// Entity-specific modals (from shared or modules)
export { default as BatchModal } from '../../modules/order/components/BatchModal';
export { default as ConsigneeModal } from '../../modules/order/components/ConsigneeModal';
export { default as CategoryModal } from '../../shared/components/modals/CustomCategoryModel';
export { default as CustomCategoryModel } from '../../shared/components/modals/CustomCategoryModel';
export { default as ClientModal } from '../../shared/components/modals/CustomClientModel';
export { default as CustomClientModel } from '../../shared/components/modals/CustomClientModel';
export { default as SupplierModal } from '../../shared/components/modals/CustomSupplierModel';
export { default as CustomSupplierModel } from '../../shared/components/modals/CustomSupplierModel';
export { default as VendorModal } from '../../shared/components/modals/CustomVendorModel';
export { default as CustomVendorModel } from '../../shared/components/modals/CustomVendorModel';
export { default as InkAndChemicalModal } from '../../shared/components/modals/CustomInkAndChemical';
export { default as CustomInkAndChemical } from '../../shared/components/modals/CustomInkAndChemical';
