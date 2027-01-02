import { Module, OnModuleInit } from '@nestjs/common';
import { DocumentTypeRegistry } from '../../core/documents/document-types';
import { defineLifecycle } from '../../core/documents/lifecycle';
import { MastersModule } from '../masters/masters.module';
import { ReceivingModule } from '../receiving/receiving.module';
import { StockModule } from '../stock/stock.module';
import { CP, CustomerPaperService } from './customer-paper.service';
import { DeskNeedsService } from './desk-needs.service';
import { DeskReceivingService } from './desk-receiving.service';
import { DeskStoreService } from './desk-store.service';
import { FloorMapService } from './floor-map.service';
import { RacksService } from './racks.service';

const SERVICES = [RacksService, DeskNeedsService, DeskReceivingService, CustomerPaperService, DeskStoreService, FloorMapService];

/** What the inventory pages do by pallet (owner 2027-01-01), over the inventory documents as they are */
@Module({ imports: [StockModule, ReceivingModule, MastersModule], providers: SERVICES, exports: SERVICES })
export class InventoryDeskModule implements OnModuleInit {
  constructor(private readonly types: DocumentTypeRegistry) {}

  onModuleInit(): void {
    // A customer's own paper in (counted, then checked) or its balance back (done at once)
    this.types.register({
      type: CP,
      label: 'Customer paper',
      readRights: ['stock_read', 'grn_read'],
      numberPattern: 'CP-{YYYY}-{####}',
      lifecycle: defineLifecycle({
        initial: 'waiting_qc',
        closed: ['done', 'cancelled'],
        actions: {
          qc: { from: ['waiting_qc'], to: 'done', label: 'finish' },
          cancel: { from: ['waiting_qc'], to: 'cancelled', label: 'cancel', requiresReason: true },
        },
      }),
    });
  }
}
