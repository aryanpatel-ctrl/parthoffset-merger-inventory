import { CLIENT_MAX_FACTORIES, MAX_FACTORIES } from './domain/parties';
import { DEFAULT_TIME_ZONE } from '../../common/local-dates';
import { Module, OnModuleInit } from '@nestjs/common';
import { jobCardMaterials } from '../../db/schema';
import { z } from 'zod';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { SettingsService } from '../../core/settings/settings.service';
import { CategoriesService } from './categories.service';
import { ClientsService } from './clients.service';
import { FloorMastersController } from './floor-masters.controller';
import { FloorPeopleService } from './floor-people.service';
import { ITEM_TYPES, ItemType } from './domain/item-types';
import { TOOL_KINDS, TOOL_READ_RIGHTS } from './domain/production-masters';
import { FINISHED_GOODS_HSN, HSN_MIN_DIGITS, ItemsService } from './items.service';
import { SupplierTermsService } from './supplier-terms.service';
import { MachinesService } from './machines.service';
import { ProcessMasterService } from './process-master.service';
import { MasterCodesService } from './master-codes.service';
import { ManufacturingBaselineService } from './manufacturing-baseline.service';
import { AddressUsageHooks } from './address-usage-hooks';
import { ItemUsageHooks, rowsNaming } from './item-usage-hooks';
import { OperationStandardsService } from './operation-standards.service';
import { MastersController } from './masters.controller';
import { OrderMastersController } from './order-masters.controller';
import { OrderModesService } from './order-modes.service';
import { PaperTypesService } from './paper-types.service';
import { OPTION_READ_RIGHTS, ProcessOptionsService } from './process-options.service';
import { ProductionMastersController } from './production-masters.controller';
import { ProductsService } from './products.service';
import { OperationTypesService } from './operation-types.service';
import { ReasonsService } from './reasons.service';
import { RoutingsController } from './routings.controller';
import { RoutingsService } from './routings.service';
import { ShiftsService } from './shifts.service';
import { SuppliersService } from './suppliers.service';
import { ToolingMastersController } from './tooling-masters.controller';
import { ToolsService } from './tools.service';

const ORDER_MASTERS = [PaperTypesService, CategoriesService, OrderModesService, ClientsService, ProductsService, ProcessOptionsService];
const PRODUCTION_MASTERS = [MachinesService, ToolsService, RoutingsService, OperationTypesService, ReasonsService, ShiftsService, FloorPeopleService, OperationStandardsService,
  ManufacturingBaselineService];

/**
 * Masters: the item master (every type) and suppliers (with their roles: material, tooling, job work); the order flow's
 * paper types, categories, order modes, clients and products; production options; machines (the work centres), their
 * operations and the routings per category; reusable tools; the shop floor's reasons, shifts and people
 */
@Module({
  controllers: [MastersController, OrderMastersController, ProductionMastersController, ToolingMastersController, RoutingsController, FloorMastersController],
  providers: [ProcessMasterService, MasterCodesService, ItemUsageHooks, AddressUsageHooks, ItemsService, SuppliersService, SupplierTermsService, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
  exports: [ProcessMasterService, ItemUsageHooks, AddressUsageHooks, ItemsService, SuppliersService, SupplierTermsService, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
})
export class MastersModule implements OnModuleInit {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly settings: SettingsService,
    private readonly types: DocumentTypeRegistry,
    private readonly tools: ToolsService,
    private readonly options: ProcessOptionsService,
    private readonly usage: ItemUsageHooks,
  ) {}

  onModuleInit(): void {
    this.usage.provide('Job Card materials', rowsNaming(jobCardMaterials, jobCardMaterials.itemId));
    // A master's readers see its change history (owner decision 2026-10-31): each master's own read right, held
    // anywhere, as its screen (GET /admin/documents/:id/changes); by the doc_type its change documents carry
    this.types.registerRecord({ type: 'ITEM', label: 'Item', readRights: ['item_read'] });
    this.types.registerRecord({ type: 'SUPPLIER', label: 'Supplier', readRights: ['supplier_read'] });
    this.types.registerRecord({ type: 'PAPER_TYPE', label: 'Paper type', readRights: ['paperType_read'] });
    this.types.registerRecord({ type: 'CATEGORY', label: 'Category', readRights: ['category_read'] });
    this.types.registerRecord({ type: 'ORDER_MODE', label: 'Order mode', readRights: ['orderMode_read'] });
    this.types.registerRecord({ type: 'CLIENT', label: 'Client', readRights: ['client_read'] });
    this.types.registerRecord({ type: 'PRODUCT', label: 'Product', readRights: ['product_read'] });
    this.types.registerRecord({ type: 'MACHINE', label: 'Machine', readRights: ['machine_read'] });
    // A tool and a production option: their kind's own read right, as their screens (an emboss block: embossBlock_read)
    this.types.registerRecord({
      type: 'TOOL', label: 'Tool', readRights: TOOL_READ_RIGHTS,
      readRightsOf: async (ctx, id) => [`${TOOL_KINDS[(await this.tools.get(ctx, id)).kind].right}_read`],
    });
    this.types.registerRecord({
      type: 'PROCESS_OPTION', label: 'Production option', readRights: OPTION_READ_RIGHTS,
      readRightsOf: async (ctx, id) => [`${(await this.options.get(ctx, id)).kind}_read`],
    });
    (Object.keys(ITEM_TYPES) as ItemType[]).forEach((type) => this.codes.defineKind(`item.${type}`, `${ITEM_TYPES[type].label} item`, ITEM_TYPES[type].codePattern));
    this.codes.defineKind('supplier', 'Supplier', 'SUP{####}');
    // Parth Offset sets PARC{####} for clients and P{#####}{CAT} for products (P00001BO: the category's code at the end)
    this.codes.defineKind('client', 'Client', 'CLI{####}');
    this.codes.defineKind('product', 'Product', 'PRD{#####}', ['CAT']);
    this.codes.defineKind('machine', 'Machine', 'MCH{###}');
    this.codes.defineKind('floorPerson', 'Shop-floor person', 'OPR{###}');
    this.settings.define({ key: CLIENT_MAX_FACTORIES, label: 'How many factory addresses a client may have (the main factory and its other units)', schema: z.number().int().min(1).max(20), default: MAX_FACTORIES, scopes: ['tenant'] });
    this.settings.define({ key: FINISHED_GOODS_HSN, label: 'HSN of the finished goods (a product\'s item is made with it; 481920: folding cartons)', schema: z.string().regex(/^\d{4}(\d{2}(\d{2})?)?$/).nullable(), default: '481920', scopes: ['tenant', 'company'] });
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
