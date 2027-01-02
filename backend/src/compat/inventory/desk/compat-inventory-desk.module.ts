import { Module } from '@nestjs/common';
import { InventoryDeskModule } from '../../../modules/inventory-desk/inventory-desk.module';
import { CompatInventoryDeskController } from './compat-inventory-desk.controller';

/** What the inventory pages do by pallet (/inventory-desk/…) */
@Module({ imports: [InventoryDeskModule], controllers: [CompatInventoryDeskController] })
export class CompatInventoryDeskModule {}
