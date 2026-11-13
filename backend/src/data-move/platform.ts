import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { loadEnv } from '../config/env';
import { DocumentTypeRegistry } from '../core/documents/document-types';
import { FinishedGoodsOpeningService } from '../modules/manufacturing/fg-opening.service';
import { RfqService } from '../modules/purchasing/rfq.service';

/**
 * The platform's own code, for what the move must not work out itself (one owner per record): a quotation review's
 * comparison is the RFQ module's (RfqService.comparison), a document type's number pattern its module's. The app is
 * started as an application context only (no HTTP server, no background work: OUTBOX_POLL=false, no scheduler, no
 * mail or WhatsApp), on the same database, inside the move's own transaction for each call.
 */
export interface PlatformServices {
  comparison: (tx: unknown, tenantId: string, rfqId: string) => Promise<unknown>;
  /** The moved jobs' pieces still to dispatch, as opening finished goods stock (FinishedGoodsOpeningService) */
  openingFinishedGoods: (tx: unknown, tenantId: string) => Promise<{ posted: { orderNumber: string; quantity: number }[] }>;
  numberPattern: (docType: string) => string | null;
  close: () => Promise<void>;
}

export const startPlatform = async (databaseUrl: string): Promise<PlatformServices> => {
  // Its own settings only (never a .env file): a throwaway signing secret, nothing that sends or polls
  const env = loadEnv({ NODE_ENV: 'production', DATABASE_URL: databaseUrl, JWT_SECRET: randomBytes(32).toString('hex'), OUTBOX_POLL: 'false', SCHEDULER: 'false' });
  const app = await NestFactory.createApplicationContext(AppModule.forRoot(env), { logger: ['error'] });
  const rfqs = app.get(RfqService);
  const types = app.get(DocumentTypeRegistry);
  const fgOpening = app.get(FinishedGoodsOpeningService);
  return {
    comparison: (tx, tenantId, rfqId) => rfqs.comparison({ tx: tx as never, tenantId, userId: null }, rfqId),
    openingFinishedGoods: (tx, tenantId) => fgOpening.openMoved({ tx: tx as never, tenantId, userId: null }),
    numberPattern: (docType) => (types.has(docType) ? types.get(docType).numberPattern : null),
    close: () => app.close(),
  };
};
