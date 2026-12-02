import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import { ok } from '../../common/http';
import { DbService } from '../../db/db.service';
import { Public } from '../auth/auth.guard';

/** A call made on the server itself (the deploy's health check), not one passed on by a proxy from outside */
export const isLocalCall = (ip: string | undefined, forwardedFor: unknown): boolean => !forwardedFor
  && !!ip && /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/.test(ip);

@Controller()
export class HealthController {
  constructor(private readonly db: DbService) {}

  /**
   * Up. The database's name and the release only to a call made on the server itself (the deploy's check, as for
   * the current app): anyone else learns only that it is up
   */
  @Public()
  @Get(['health', 'admin/health'])
  async health(@Req() req: Request) {
    if (!isLocalCall(req.ip ?? req.socket?.remoteAddress, req.headers['x-forwarded-for'])) return ok('ParthOffset platform is healthy', {});
    return ok('ParthOffset platform is healthy', { db: { name: await this.db.databaseName() }, release: process.env.RELEASE || null });
  }
}
