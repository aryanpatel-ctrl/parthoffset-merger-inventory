/**
 * Master Module Components
 *
 * Note: Shared modal components (CustomClientModel, CustomVendorModel, etc.)
 * are now located in shared/components/modals/ as they're used across multiple modules.
 */

// Re-export shared modals for convenience
export {
  CustomClientModel,
  CustomVendorModel,
  CustomSupplierModel,
  CustomCategoryModel,
  CustomInkAndChemical,
} from '@shared/components/modals';
