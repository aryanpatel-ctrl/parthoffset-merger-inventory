import { Body, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { DomainError } from '../../../core/domain-error';
import { ScanRecordsService } from '../../../core/records/scan-records.service';
import { ScannersService } from '../../../core/records/scanners.service';
import { DbService } from '../../../db/db.service';
import { Auth, RightInService } from '../../../modules/auth/auth.guard';
import { ScanService } from '../../../modules/manufacturing/scan.service';
import { CompatController, oldOk } from '../../compat-http';
import { legacyId } from '../../compat-ids';
import { readAs, runAs } from '../orders-shared';

/**
 * Barcode scanning: GET scan?code= answers what a scanned or typed code is (a document, a work order's operation, a
 * tool, an item, a machine) with where it stands, by its page id; POST scan/pictures gives the QR pictures of codes to
 * print. A small answer on purpose: a scanner on the floor reads it on a slow connection
 */
@CompatController('scan')
export class CompatScanController {
  constructor(private readonly db: DbService, private readonly scan: ScanService, private readonly scans: ScanRecordsService, private readonly scanners: ScannersService) {}

  @Get()
  @RightInService("each match by its own read right: a document's type read right for its company and plant, machine_read for a tool or a machine, stock_read for an item")
  async resolve(@Auth() who: Principal, @Query() query: Record<string, unknown>, @Headers('x-scanner') key?: string) {
    const from = await this.scanners.check(who, key);
    const found = await readAs(this.db, who, (ctx) => this.scan.resolve(ctx, who, query.code)).catch(async (e) => {
      if (e instanceof DomainError) await this.scans.refused(who, query.code, 'Scan box', e.message, null, from?.id);
      throw e;
    });
    return oldOk('Found', {
      code: found.code,
      matches: found.matches.map((m) => ({ ...m, _id: m.kind === 'operation' ? `${legacyId(m.woId)}|${m.seq}` : legacyId(m.id), id: undefined, woId: m.woId ? legacyId(m.woId) : undefined })),
    });
  }

  /** print (what is printed: "Pallets", "Racks"): the labels are recorded, and each answers which print of its code it is */
  @Post('pictures')
  @HttpCode(200)
  @RightInService('none: a picture of the codes sent, nothing is read')
  async pictures(@Auth() who: Principal, @Body() body: { codes?: unknown; print?: unknown } | undefined) {
    const pictures = await this.scan.pictures(body?.codes);
    if (!body?.print) return oldOk('Pictures', pictures);
    return oldOk('Pictures', { pictures, prints: await runAs(this.db, who, (ctx) => this.scans.printed(ctx, Object.keys(pictures), body.print)) });
  }
}
