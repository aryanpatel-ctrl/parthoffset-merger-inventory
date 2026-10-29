import { Module, OnModuleInit } from '@nestjs/common';
import { ITEM_TYPES, ItemType } from './domain/item-types';
import { ItemsService } from './items.service';
import { MasterCodesService } from './master-codes.service';
import { MastersController } from './masters.controller';
import { SuppliersService } from './suppliers.service';

/** Masters: the item master (every type) and suppliers */
@Module({
  controllers: [MastersController],
  providers: [MasterCodesService, ItemsService, SuppliersService],
  exports: [ItemsService, SuppliersService],
})
export class MastersModule implements OnModuleInit {
  constructor(private readonly codes: MasterCodesService) {}

  onModuleInit(): void {
    (Object.keys(ITEM_TYPES) as ItemType[]).forEach((type) => this.codes.defineKind(`item.${type}`, `${ITEM_TYPES[type].label} item`, ITEM_TYPES[type].codePattern));
    this.codes.defineKind('supplier', 'Supplier', 'SUP{####}');
  }
}
