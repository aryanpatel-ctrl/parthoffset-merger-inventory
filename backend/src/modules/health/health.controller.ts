import { Controller, Get } from '@nestjs/common';
import { ok } from '../../common/http';
import { DbService } from '../../db/db.service';
import { Public } from '../auth/auth.guard';

@Controller()
export class HealthController {
  constructor(private readonly db: DbService) {}

  /** Up, and which database it is on (the deploy checks the name, as for the current app) */
  @Public()
  @Get(['health', 'admin/health'])
  async health() {
    return ok('ParthOffset platform is healthy', { db: { name: await this.db.databaseName() }, release: process.env.RELEASE || null });
  }
}
