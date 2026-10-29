import { Module, OnModuleInit } from '@nestjs/common';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { MastersModule } from '../masters/masters.module';
import { InventoryController } from './inventory.controller';
import { MATDOC, StockLedgerService } from './stock-ledger.service';

/** Inventory: the stock ledger (material documents, balances, valuation); purchasing documents build on it */
@Module({
  imports: [MastersModule],
  controllers: [InventoryController],
  providers: [StockLedgerService],
  exports: [StockLedgerService],
})
export class InventoryModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry) {}

  onModuleInit(): void {
    // Material documents never block the documents they came from: their stock is handled by those documents
    // (cancelling a GRN reverses its posting)
    this.types.register({
      type: MATDOC,
      label: 'Material document',
      numberPattern: 'MD-{YYYY}-{######}',
      lifecycle: defineLifecycle({ initial: 'posted', closed: ['posted', 'reversed'], actions: { reverse: { from: ['posted'], to: 'reversed', requiresReason: true } } }),
    });
  }
}
