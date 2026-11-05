import type { INestApplication } from '@nestjs/common';
import { DocumentService } from '../../src/core/documents/documents.service';
import type { Ctx } from '../../src/db/db.service';

/**
 * A Job Card taken through its stages for a test that needs what comes after them (a dispatch, a close): the real status
 * moves, one at a time, as the floor's entries will make them
 */
export const jobProduced = async (app: INestApplication, ctx: Ctx, id: string) => {
  const docs = app.get(DocumentService);
  for (const action of ['release', 'start', 'finish']) await docs.transition(ctx, { id, action });
};
