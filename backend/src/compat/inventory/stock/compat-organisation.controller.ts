import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { Principal } from '../../../core/authz/authz';
import { LOCATION_KIND_LIST, LOCATION_KINDS, LocationKind } from '../../../core/org/location-kinds';
import { OrgService } from '../../../core/org/org.service';
import { DbService } from '../../../db/db.service';
import { companies, holidayLists, plants, shifts, storageLocations } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { ShiftsService } from '../../../modules/masters/shifts.service';
import { CompatController, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { optionalIdIn, read, run } from '../shared';
import { masterListAsk, pageOfRows } from './master-list-ask';

const ORG = 'org_manage';
/** The places the platform makes itself (a plant's work in process, a job worker's works): not added on the screen */
const MADE_BY_PLATFORM: readonly LocationKind[] = ['wip', 'vendor'];
const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
const NOT_FOUND = 'Not found (removed in the meantime?). Reload the page.';

/** The Organisation screen: company, plants and storage locations, on OrgService. Rights: org_manage (the current app's inventoryLocation keys) */
@CompatController('inventory/organisation')
export class CompatOrganisationController {
  constructor(private readonly db: DbService, private readonly org: OrgService) {}

  /** A Default Holiday List as the form sends it (0234): its id; "" or null: none; not sent: kept */
  private async holidayListOf(ctx: Parameters<Parameters<typeof run>[2]>[0], value: unknown): Promise<string | null | undefined> {
    if (value === undefined) return undefined;
    return value ? platformId(ctx.tx, holidayLists, value, 'Holiday List not found (removed in the meantime?). Reload the page.') : null;
  }

  @Get()
  @RequirePermission(ORG)
  async structure(@Auth() who: Principal) {
    return oldOk('Organisation', await read(this.db, who, async (ctx) => mongoIds(await this.org.structure(ctx))));
  }

  /** What a storage location is for, in the platform's words (the screen's list); a plant's WIP and job workers' places are made by the platform */
  @Get('location-kinds')
  @RequirePermission(ORG)
  locationKinds() {
    return oldOk('Location kinds', { kinds: LOCATION_KIND_LIST.map((value) => ({ value, label: LOCATION_KINDS[value], addable: !MADE_BY_PLATFORM.includes(value) })) });
  }

  @Put('companies/:id')
  @RequirePermission(ORG)
  async company(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Company saved', await run(this.db, who, async (ctx) => {
      const companyId = await platformId(ctx.tx, companies, id, NOT_FOUND);
      await this.org.assertManage(ctx, who, { companyId });
      return mongoIds(await this.org.updateCompany(ctx, companyId, {
        name: text(body?.name), legalName: text(body?.legalName) ?? null, gstin: text(body?.gstin) ?? null, timeZone: text(body?.timeZone),
        defaultHolidayListId: await this.holidayListOf(ctx, body?.defaultHolidayListId),
      }));
    }));
  }

  @Post('plants')
  @RequirePermission(ORG)
  async addPlant(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Plant added', await run(this.db, who, async (ctx) => {
      const companyId = await platformId(ctx.tx, companies, String(body?.companyId), NOT_FOUND);
      await this.org.assertManage(ctx, who, { companyId });
      return mongoIds(await this.org.createPlant(ctx, { companyId, code: String(body?.code ?? '').trim().toUpperCase(), name: String(body?.name ?? '').trim(), address: text(body?.address) }));
    }));
  }

  @Put('plants/:id')
  @RequirePermission(ORG)
  async plant(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Plant saved', await run(this.db, who, async (ctx) => {
      const plantId = await platformId(ctx.tx, plants, id, NOT_FOUND);
      await this.org.assertManage(ctx, who, { plantId });
      return mongoIds(await this.org.updatePlant(ctx, plantId, { name: text(body?.name), address: text(body?.address) ?? null, defaultHolidayListId: await this.holidayListOf(ctx, body?.defaultHolidayListId) }));
    }));
  }

  @Post('plants/:id/status')
  @HttpCode(200)
  @RequirePermission(ORG)
  async plantStatus(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Plant status changed', await run(this.db, who, async (ctx) => {
      const plantId = await platformId(ctx.tx, plants, id, NOT_FOUND);
      await this.org.assertManage(ctx, who, { plantId });
      return mongoIds(await this.org.setPlantStatus(ctx, plantId, body?.status, text(body?.reason)));
    }));
  }

  @Post('locations')
  @RequirePermission(ORG)
  async addLocation(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Storage location added', await run(this.db, who, async (ctx) => {
      const plantId = await platformId(ctx.tx, plants, String(body?.plantId), NOT_FOUND);
      await this.org.assertManage(ctx, who, { plantId });
      // A rack or bin under a group (parentId), or a group itself (isGroup): racks and bins, migration 0218
      const parentId = await optionalIdIn(ctx.tx, storageLocations, body?.parentId || null, NOT_FOUND);
      return mongoIds(await this.org.createStorageLocation(ctx, { plantId, code: String(body?.code ?? '').trim().toUpperCase(), name: String(body?.name ?? '').trim(), kind: text(body?.kind), parentId, isGroup: body?.isGroup === true }));
    }));
  }

  @Put('locations/:id')
  @RequirePermission(ORG)
  async location(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Storage location saved', await run(this.db, who, async (ctx) => {
      const storageLocationId = await platformId(ctx.tx, storageLocations, id, NOT_FOUND);
      await this.org.assertManage(ctx, who, { storageLocationId });
      // Moved under another group (parentId; null or '': to the top level), made a group or not (isGroup); not sent: kept
      const parentId = body && 'parentId' in body ? await optionalIdIn(ctx.tx, storageLocations, body.parentId || null, NOT_FOUND) : undefined;
      return mongoIds(await this.org.updateStorageLocation(ctx, storageLocationId, { name: text(body?.name), parentId, isGroup: typeof body?.isGroup === 'boolean' ? body.isGroup : undefined }));
    }));
  }

  @Post('locations/:id/status')
  @HttpCode(200)
  @RequirePermission(ORG)
  async locationStatus(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Storage location status changed', await run(this.db, who, async (ctx) => {
      const storageLocationId = await platformId(ctx.tx, storageLocations, id, NOT_FOUND);
      await this.org.assertManage(ctx, who, { storageLocationId });
      return mongoIds(await this.org.setStorageLocationStatus(ctx, storageLocationId, body?.status, text(body?.reason)));
    }));
  }
}

/** The Shifts screen, on ShiftsService: its rights per plant are the service's */
@CompatController('inventory/shifts')
export class CompatShiftsController {
  constructor(private readonly db: DbService, private readonly shifts: ShiftsService) {}

  private values = async (ctx: Parameters<Parameters<typeof run>[2]>[0], body: Record<string, unknown>) => ({
    plantId: (await optionalIdIn(ctx.tx, plants, body?.plantId || null, 'Plant not found')) ?? undefined, name: text(body?.name), startsAt: text(body?.startsAt), endsAt: text(body?.endsAt), reason: text(body?.reason),
  });

  /**
   * ?status=all: inactive ones too (every row, as the old screen read them). The Job Sheet style list's words (owner
   * 2026-11-17): its tab as ?filter= on shiftStatus (active, inactive), ?search= (a name or plant), ?sort=, a page of them
   */
  @Get()
  @RequirePermission('shift_read')
  async list(@Auth() who: Principal, @Query() query: Record<string, unknown>) {
    const ask = masterListAsk(query, 'shiftStatus');
    const status = text(query.status);
    return oldOk('Shifts', await read(this.db, who, async (ctx) => mongoIds(ask.layout
      ? pageOfRows(await this.shifts.list(ctx, { status, statuses: ask.statuses, q: ask.q, sort: ask.sort }), query)
      : await this.shifts.list(ctx, status ? { status } : {}))));
  }

  @Post()
  @RequirePermission('shift_create')
  async create(@Auth() who: Principal, @Body() body: Record<string, unknown>) {
    return oldOk('Shift added', await run(this.db, who, async (ctx) => mongoIds(await this.shifts.create(ctx, who, await this.values(ctx, body)))));
  }

  @Put(':id')
  @RequirePermission('shift_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Shift saved', await run(this.db, who, async (ctx) => mongoIds(await this.shifts.update(ctx, who, await platformId(ctx.tx, shifts, id, NOT_FOUND), await this.values(ctx, body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('shift_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Record<string, unknown>) {
    return oldOk('Shift status changed', await run(this.db, who, async (ctx) => mongoIds(await this.shifts.setStatus(ctx, who, await platformId(ctx.tx, shifts, id, NOT_FOUND), Number(body?.status), text(body?.reason)))));
  }
}
