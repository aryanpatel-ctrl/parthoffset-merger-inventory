import { CLIENT_MAX_FACTORIES, MAX_FACTORIES } from './domain/parties';
import { DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { SettingsService } from '../../core/settings/settings.service';
import { CategoriesService } from './categories.service';
import { ClientsService } from './clients.service';
import { FloorMastersController } from './floor-masters.controller';
import { FloorPeopleService, OPERATOR_CHECK } from './floor-people.service';
import { ITEM_TYPES, ItemType } from './domain/item-types';
import { CATEGORY_CODE_PREFIX, CODE_PREFIX, PAPER_TYPE_CODE_PREFIX } from './domain/categories';
import { TOOL_KINDS, TOOL_READ_RIGHTS } from './domain/production-masters';
import { FINISHED_GOODS_HSN, HSN_MIN_DIGITS, ItemsService, PAPER_NEEDS_SIZE, PAPER_NEEDS_TYPE } from './items.service';
import { SupplierTermsService } from './supplier-terms.service';
import { MachinesService, PRESS_NEEDS_COLOURS } from './machines.service';
import { MachineTypesService } from './machine-types.service';
import { HolidayListsService } from './holiday-lists.service';
import { ProcessMasterService } from './process-master.service';
import { QcInstrumentsService } from './qc-instruments.service';
import { QcCheckListService } from './qc-check-list.service';
import { MasterCodesService } from './master-codes.service';
import { ManufacturingBaselineService } from './manufacturing-baseline.service';
import { AddressUsageHooks } from './address-usage-hooks';
import { ItemUsageHooks } from './item-usage-hooks';
import { OperationStandardsService } from './operation-standards.service';
import { MastersController } from './masters.controller';
import { OrderMastersController } from './order-masters.controller';
import { OrderModesService } from './order-modes.service';
import { PaperTypesService } from './paper-types.service';
import { OPTION_READ_RIGHTS, ProcessOptionsService } from './process-options.service';
import { FinishStandardsService } from './finish-standards.service';
import { MasterCheckService } from './master-check.service';
import { ProductionMastersController } from './production-masters.controller';
import { ProductsService } from './products.service';
import { OperationTypesService } from './operation-types.service';
import { ReasonsService } from './reasons.service';
import { RoutingsController } from './routings.controller';
import { RoutingsService } from './routings.service';
import { ShiftsService } from './shifts.service';
import { SuppliersService } from './suppliers.service';
import { ToolingMastersController } from './tooling-masters.controller';
import { TOOL_RECEIVED_INSPECTION, ToolsService } from './tools.service';
import { UnitsService } from './units.service';
import { UnitConversionsService } from './unit-conversions.service';
import { ItemAttributesService } from './item-attributes.service';
import { HsnCodesService } from './hsn-codes.service';
import { ItemGroupsService } from './item-groups.service';
import { ItemTaxService, ItemTaxTemplatesService } from './item-tax.service';
import { BUYING_PRICE_LIST, ItemPricesService, PriceListsService, SELLING_PRICE_LIST } from './item-prices.service';
import { ItemVariantsService } from './item-variants.service';
import { PaymentTermsService } from './payment-terms.service';
import { AddressContactsService } from './address-contacts.service';
import { ADD_TYPED_VALUES, VARIANT_FIELD_CHOICES, VARIANT_FIELDS, VARIANT_UPDATE } from './domain/item-attributes';

const ORDER_MASTERS = [PaperTypesService, CategoriesService, OrderModesService, ClientsService, ProductsService, ProcessOptionsService, FinishStandardsService, MasterCheckService];
// The item master's own masters as ERPNext keeps them (report 2026-12-01 items 8, 9, 11, customer prices): Item Attribute
// and variants, Item Tax Template, GST HSN Code, Item Group, Price List and Item Price
const ITEM_MASTERS = [ItemAttributesService, ItemVariantsService, ItemTaxTemplatesService, ItemTaxService, HsnCodesService, ItemGroupsService, PriceListsService, ItemPricesService];
// The parties' own masters (report 2026-12-01 items 12, 13, as ERPNext): Payment Term and Payment Terms Template; Address & Contacts
const PARTY_MASTERS = [PaymentTermsService, AddressContactsService];
const PRODUCTION_MASTERS = [MachinesService, MachineTypesService, HolidayListsService, ToolsService, RoutingsService, OperationTypesService, ReasonsService, ShiftsService, FloorPeopleService, OperationStandardsService,
  ManufacturingBaselineService, QcCheckListService, QcInstrumentsService];

/**
 * Masters: the item master (every type) and suppliers (with their roles: material, tooling, job work); the order flow's
 * paper types, categories, order modes, clients and products; production options; machines (the work centres), their
 * operations and the routings per category; reusable tools; the shop floor's reasons, shifts and people
 */
@Module({
  controllers: [MastersController, OrderMastersController, ProductionMastersController, ToolingMastersController, RoutingsController, FloorMastersController],
  providers: [ProcessMasterService, MasterCodesService, ItemUsageHooks, AddressUsageHooks, ItemsService, UnitsService, UnitConversionsService, SuppliersService, SupplierTermsService, ...ITEM_MASTERS, ...PARTY_MASTERS, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
  exports: [ProcessMasterService, MasterCodesService, ItemUsageHooks, AddressUsageHooks, ItemsService, UnitsService, UnitConversionsService, SuppliersService, SupplierTermsService, ...ITEM_MASTERS, ...PARTY_MASTERS, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
})
export class MastersModule implements OnModuleInit {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly settings: SettingsService,
    private readonly types: DocumentTypeRegistry,
    private readonly tools: ToolsService,
    private readonly options: ProcessOptionsService,
  ) {}

  onModuleInit(): void {
    // A master's readers see its change history (owner decision 2026-10-31): each master's own read right, held
    // anywhere, as its screen (GET /admin/documents/:id/changes); by the doc_type its change documents carry
    this.types.registerRecord({ type: 'ITEM', label: 'Item', readRights: ['item_read'] });
    this.types.registerRecord({ type: 'UNIT', label: 'Unit', readRights: ['unit_read'] });
    this.types.registerRecord({ type: 'UNIT_CONVERSION', label: 'Unit conversion', readRights: ['unit_read'] });
    this.types.registerRecord({ type: 'ITEM_ATTRIBUTE', label: 'Item attribute', readRights: ['itemAttribute_read'] });
    this.types.registerRecord({ type: 'ITEM_TAX_TEMPLATE', label: 'Item tax template', readRights: ['itemTaxTemplate_read'] });
    this.types.registerRecord({ type: 'HSN_CODE', label: 'GST HSN code', readRights: ['hsn_read'] });
    this.types.registerRecord({ type: 'ITEM_GROUP', label: 'Item group', readRights: ['itemGroup_read'] });
    this.types.registerRecord({ type: 'PRICE_LIST', label: 'Price list', readRights: ['priceList_read'] });
    this.types.registerRecord({ type: 'ITEM_PRICE', label: 'Item price', readRights: ['itemPrice_read'] });
    this.types.registerRecord({ type: 'PAYMENT_TERM', label: 'Payment Term', readRights: ['paymentTerm_read'] });
    this.types.registerRecord({ type: 'PAYMENT_TERMS_TEMPLATE', label: 'Payment Terms Template', readRights: ['paymentTermsTemplate_read'] });
    this.types.registerRecord({ type: 'SUPPLIER', label: 'Supplier', readRights: ['supplier_read'] });
    this.types.registerRecord({ type: 'PAPER_TYPE', label: 'Paper type', readRights: ['paperType_read'] });
    this.types.registerRecord({ type: 'CATEGORY', label: 'Category', readRights: ['category_read'] });
    this.types.registerRecord({ type: 'ORDER_MODE', label: 'Order mode', readRights: ['orderMode_read'] });
    this.types.registerRecord({ type: 'CLIENT', label: 'Client', readRights: ['client_read'] });
    this.types.registerRecord({ type: 'PRODUCT', label: 'Product', readRights: ['product_read'] });
    this.types.registerRecord({ type: 'MACHINE', label: 'Machine', readRights: ['machine_read'] });
    this.types.registerRecord({ type: 'MACHINE_TYPE', label: 'Workstation Type', readRights: ['machineType_read'] });
    // A tool and a production option: their kind's own read right, as their screens (an emboss block: embossBlock_read)
    this.types.registerRecord({
      type: 'TOOL', label: 'Tool', readRights: TOOL_READ_RIGHTS,
      readRightsOf: async (ctx, id) => [`${TOOL_KINDS[(await this.tools.get(ctx, id)).kind].right}_read`],
    });
    this.types.registerRecord({
      type: 'PROCESS_OPTION', label: 'Production option', readRights: OPTION_READ_RIGHTS,
      readRightsOf: async (ctx, id) => [`${(await this.options.get(ctx, id)).kind}_read`],
    });
    // The coating and lamination film masters (owner 2026-12-12): their option kind's read right, as their screen
    this.types.registerRecord({ type: 'COATING_STANDARD', label: 'Coating', readRights: ['coating_read'] });
    this.types.registerRecord({ type: 'FILM_STANDARD', label: 'Lamination film', readRights: ['lamination_read'] });
    (Object.keys(ITEM_TYPES) as ItemType[]).forEach((type) => this.codes.defineKind(`item.${type}`, `${ITEM_TYPES[type].label} item`, ITEM_TYPES[type].codePattern));
    // An item template (ERPNext has_variants: a paper family); the database numbers one it makes itself the same way (TPL00001)
    this.codes.defineKind('item.template', 'Item template', 'TPL{#####}');
    this.codes.defineKind('supplier', 'Supplier', 'SUP{####}');
    // Parth Offset sets PARC{####} for clients and P{#####}{CAT} for products (P00001BO: the category's code at the end)
    this.codes.defineKind('client', 'Client', 'CLI{####}');
    this.codes.defineKind('product', 'Product', 'PRD{#####}', ['CAT']);
    this.codes.defineKind('machine', 'Machine', 'MCH{###}');
    this.codes.defineKind('floorPerson', 'Shop-floor person', 'OPR{###}');
    // Authorised operator (owner 2026-12-21, plan.txt step 15): Start, Hand over and Production Planning take an operator
    // only for a machine they run and a process they hold a skill for that has not run out
    this.settings.define({ key: OPERATOR_CHECK, label: 'An operator runs only the machines and processes they are authorised for (their machines and skills, on Employees): refuse anyone else, or off', schema: z.enum(['refuse', 'off']), default: 'refuse', scopes: ['tenant', 'company', 'plant'] });
    // The tool cycle (0330, the PDF: Inspect > Ready > Issued > Returned > Inspect): a new die, block or plate set is inspected before its first issue
    this.settings.define({ key: TOOL_RECEIVED_INSPECTION, label: 'Tools (dies, blocks, plates) are inspected after they come in and after each job: on, or off (Ready at once)', schema: z.boolean(), default: false, scopes: ['tenant'] });
    this.settings.define({ key: CLIENT_MAX_FACTORIES, label: 'How many factory addresses a client may have (the main factory and its other units)', schema: z.number().int().min(1).max(20), default: MAX_FACTORIES, scopes: ['tenant'] });
    this.settings.define({ key: FINISHED_GOODS_HSN, label: 'HSN of the finished goods (a product\'s item is made with it; 481920: folding cartons)', schema: z.string().regex(/^\d{4}(\d{2}(\d{2})?)?$/).nullable(), default: '481920', scopes: ['tenant', 'company'] });
    this.settings.define({ key: CATEGORY_CODE_PREFIX, label: 'Category codes: the prefix the screens show them with (PARC-BO)', schema: z.string().regex(CODE_PREFIX, 'up to 10 letters, digits and dashes'), default: 'PARC-', scopes: ['tenant'] });
    this.settings.define({ key: PAPER_TYPE_CODE_PREFIX, label: 'Paper type codes: the prefix the screens show them with (PARPT-AP)', schema: z.string().regex(CODE_PREFIX, 'up to 10 letters, digits and dashes'), default: 'PARPT-', scopes: ['tenant'] });
    this.settings.define({ key: ADD_TYPED_VALUES, label: 'A paper quality, mill, size or HSN typed on an item that its master lacks is added to the master (off: refused until it is added there)', schema: z.boolean(), default: true, scopes: ['tenant'] });
    // ERPNext's Item Variant Settings: the fields a variant copies from its template, and whether a template's change reaches its variants
    this.settings.define({ key: VARIANT_FIELDS, label: 'Item variants: the fields a variant copies from its template', schema: z.array(z.enum(VARIANT_FIELD_CHOICES)), default: [...VARIANT_FIELD_CHOICES], scopes: ['tenant'] });
    this.settings.define({ key: VARIANT_UPDATE, label: 'Item variants: a template\'s change to those fields reaches its variants', schema: z.boolean(), default: true, scopes: ['tenant'] });
    // ERPNext's Selling Settings / Buying Settings price list: the list a line's rate starts from when its party names none
    this.settings.define({ key: SELLING_PRICE_LIST, label: 'Selling price list: a Customer PO line\'s rate comes from it when the client has no default price list', schema: z.string().trim().min(1).max(140), default: 'Standard Selling', scopes: ['tenant'] });
    this.settings.define({ key: BUYING_PRICE_LIST, label: 'Buying price list: a PO line\'s rate comes from it when the supplier and the item group have no default price list', schema: z.string().trim().min(1).max(140), default: 'Standard Buying', scopes: ['tenant'] });
    this.settings.define({ key: PRESS_NEEDS_COLOURS, label: 'A press is saved only with the most colours it prints in one pass (its passes are planned from it)', schema: z.boolean(), default: true, scopes: ['tenant'] });
    this.settings.define({ key: PAPER_NEEDS_TYPE, label: 'A paper saved on its form needs its Paper Type (whether it is coated: the ink and coating use it)', schema: z.boolean(), default: true, scopes: ['tenant'] });
    this.settings.define({ key: PAPER_NEEDS_SIZE, label: 'A paper is saved only with its sheet width and length (the ink, coating and sheet checks need them)', schema: z.boolean(), default: true, scopes: ['tenant'] });
    this.settings.define({ key: HSN_MIN_DIGITS, label: 'HSN digits: the least an item\'s HSN code has (4, 6 or 8; 6 from ₹5 crore turnover)', schema: z.union([z.literal(4), z.literal(6), z.literal(8)]), default: 4, scopes: ['tenant'] });
    this.settings.define({
      key: 'masters.time_zone',
      label: 'Time zone of master-data dates (the day a product rate or GSM change takes effect)',
      schema: z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'must be a time zone such as Asia/Kolkata'),
      default: DEFAULT_TIME_ZONE,
      scopes: ['tenant'],
    });
  }
}
