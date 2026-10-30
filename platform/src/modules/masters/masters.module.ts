import { Module, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { SettingsService } from '../../core/settings/settings.service';
import { CategoriesService } from './categories.service';
import { ClientsService } from './clients.service';
import { ITEM_TYPES, ItemType } from './domain/item-types';
import { ItemsService } from './items.service';
import { MachinesService } from './machines.service';
import { MasterCodesService } from './master-codes.service';
import { MastersController } from './masters.controller';
import { OrderMastersController } from './order-masters.controller';
import { OrderModesService } from './order-modes.service';
import { PaperTypesService } from './paper-types.service';
import { ProcessOptionsService } from './process-options.service';
import { ProductionMastersController } from './production-masters.controller';
import { ProductsService } from './products.service';
import { SuppliersService } from './suppliers.service';
import { ToolingMastersController } from './tooling-masters.controller';
import { ToolsService } from './tools.service';

const ORDER_MASTERS = [PaperTypesService, CategoriesService, OrderModesService, ClientsService, ProductsService, ProcessOptionsService];
const PRODUCTION_MASTERS = [MachinesService, ToolsService];

/**
 * Masters: the item master (every type) and suppliers (with their roles: material, tooling); the order flow's paper
 * types, categories, order modes, clients and products; production options; machines and reusable tools
 */
@Module({
  controllers: [MastersController, OrderMastersController, ProductionMastersController, ToolingMastersController],
  providers: [MasterCodesService, ItemsService, SuppliersService, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
  exports: [ItemsService, SuppliersService, ...ORDER_MASTERS, ...PRODUCTION_MASTERS],
})
export class MastersModule implements OnModuleInit {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    (Object.keys(ITEM_TYPES) as ItemType[]).forEach((type) => this.codes.defineKind(`item.${type}`, `${ITEM_TYPES[type].label} item`, ITEM_TYPES[type].codePattern));
    this.codes.defineKind('supplier', 'Supplier', 'SUP{####}');
    // Parth Offset sets PARC{####} for clients and P{#####}{CAT} for products (P00001BO: the category's code at the end)
    this.codes.defineKind('client', 'Client', 'CLI{####}');
    this.codes.defineKind('product', 'Product', 'PRD{#####}', ['CAT']);
    this.codes.defineKind('machine', 'Machine', 'MCH{###}');
    this.settings.define({
      key: 'masters.time_zone',
      label: 'Time zone of master-data dates (the day a product rate or GSM change takes effect)',
      schema: z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'must be a time zone such as Asia/Kolkata'),
      default: 'Asia/Kolkata',
      scopes: ['tenant'],
    });
  }
}
