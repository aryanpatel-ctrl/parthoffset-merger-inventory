import { Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { RequirePermission } from '../../../modules/auth/auth.guard';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { oldListQuery } from '../../compat-shapes';
import { emptyPage, GATE_ENTRY_CODES } from './old-receiving';

const READ = 'grn_read';
const WRITE = 'grn_create';
const NOT_ON_PLATFORM = 'Gate entries are not on the platform yet';

/**
 * Gate entries (the current app's /admin/inventory/gate-entries) are not on the platform: the lists and counts the
 * screens load answer what is true there, none (an empty list, zero counts); an entry is not found; every write is
 * refused (400). A GRN is made directly against its PO
 */
@CompatController('inventory/gate-entries')
export class CompatGateEntryController {
  @Get('counts')
  @RequirePermission(READ)
  counts() {
    return oldOk('Gate entry counts', { total: 0, byStatus: Object.fromEntries(GATE_ENTRY_CODES.map((c) => [c, 0])) });
  }

  @Get()
  @RequirePermission(READ)
  list(@Query() query: Record<string, unknown>) {
    const q = oldListQuery(query);
    return oldOk('Gate entries', emptyPage(q.page, q.limit));
  }

  @Get(':id')
  @RequirePermission(READ)
  get() {
    throw new CompatError(404, 'Gate entry not found');
  }

  @Post()
  @RequirePermission(WRITE)
  create() {
    throw new CompatError(400, NOT_ON_PLATFORM);
  }

  @Put(':id')
  @RequirePermission(WRITE)
  update() {
    throw new CompatError(400, NOT_ON_PLATFORM);
  }

  @Post(':id/link-po')
  @HttpCode(200)
  @RequirePermission(WRITE)
  linkPo() {
    throw new CompatError(400, NOT_ON_PLATFORM);
  }

  @Post(':id/return')
  @HttpCode(200)
  @RequirePermission(WRITE)
  returnAtGate() {
    throw new CompatError(400, NOT_ON_PLATFORM);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission(WRITE)
  cancel() {
    throw new CompatError(400, NOT_ON_PLATFORM);
  }
}
