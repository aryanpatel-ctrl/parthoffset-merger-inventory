import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission } from '../auth/auth.guard';
import { FloorPeopleService, FloorPersonInput } from './floor-people.service';
import { ReasonInput, ReasonsService } from './reasons.service';
import { ShiftInput, ShiftsService } from './shifts.service';

type Status = { status: number; reason?: string };

/** The shop floor's masters: reasons (the company's), shifts and shop-floor people (a plant's: its rights on writes) */
@Controller('admin')
export class FloorMastersController {
  constructor(
    private readonly db: DbService,
    private readonly reasons: ReasonsService,
    private readonly shifts: ShiftsService,
    private readonly people: FloorPeopleService,
  ) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('reasons')
  @RequirePermission('reason_read')
  async listReasons(@Auth() who: Principal, @Query() query: { kind?: string; status?: string }) {
    return ok('Reasons', await this.run(who, (ctx) => this.reasons.list(ctx, query)));
  }

  @Get('reasons/:id')
  @RequirePermission('reason_read')
  async getReason(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Reason', await this.run(who, (ctx) => this.reasons.get(ctx, id)));
  }

  @Post('reasons')
  @RequirePermission('reason_create')
  async createReason(@Auth() who: Principal, @Body() body: ReasonInput) {
    return ok('Reason created', await this.run(who, (ctx) => this.reasons.create(ctx, body || {})));
  }

  @Patch('reasons/:id')
  @RequirePermission('reason_update')
  async updateReason(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ReasonInput) {
    return ok('Reason updated', await this.run(who, (ctx) => this.reasons.update(ctx, id, body || {})));
  }

  @Post('reasons/:id/status')
  @RequirePermission('reason_update')
  async reasonStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: Status) {
    return ok('Reason status changed', await this.run(who, (ctx) => this.reasons.setStatus(ctx, id, Number(body?.status), body?.reason)));
  }

  @Get('shifts')
  @RequirePermission('shift_read')
  async listShifts(@Auth() who: Principal, @Query() query: { plantId?: string; status?: string }) {
    return ok('Shifts', await this.run(who, (ctx) => this.shifts.list(ctx, query)));
  }

  @Get('shifts/:id')
  @RequirePermission('shift_read')
  async getShift(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Shift', await this.run(who, (ctx) => this.shifts.get(ctx, id)));
  }

  @Post('shifts')
  @RequirePermission('shift_create')
  async createShift(@Auth() who: Principal, @Body() body: ShiftInput) {
    return ok('Shift created', await this.run(who, (ctx) => this.shifts.create(ctx, who, body || {})));
  }

  @Patch('shifts/:id')
  @RequirePermission('shift_update')
  async updateShift(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: ShiftInput) {
    return ok('Shift updated', await this.run(who, (ctx) => this.shifts.update(ctx, who, id, body || {})));
  }

  @Post('shifts/:id/status')
  @RequirePermission('shift_update')
  async shiftStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: Status) {
    return ok('Shift status changed', await this.run(who, (ctx) => this.shifts.setStatus(ctx, who, id, Number(body?.status), body?.reason)));
  }

  @Get('floor-people')
  @RequirePermission('floorPerson_read')
  async listPeople(@Auth() who: Principal, @Query() query: { plantId?: string; workCentreId?: string; q?: string; status?: string; page?: string; limit?: string }) {
    return ok('Shop-floor people', await this.run(who, (ctx) => this.people.list(ctx, query)));
  }

  @Get('floor-people/:id')
  @RequirePermission('floorPerson_read')
  async getPerson(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Shop-floor person', await this.run(who, (ctx) => this.people.get(ctx, id)));
  }

  @Post('floor-people')
  @RequirePermission('floorPerson_create')
  async createPerson(@Auth() who: Principal, @Body() body: FloorPersonInput) {
    return ok('Shop-floor person added', await this.run(who, (ctx) => this.people.create(ctx, who, body || {})));
  }

  @Patch('floor-people/:id')
  @RequirePermission('floorPerson_update')
  async updatePerson(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: FloorPersonInput) {
    return ok('Shop-floor person updated', await this.run(who, (ctx) => this.people.update(ctx, who, id, body || {})));
  }

  @Post('floor-people/:id/status')
  @RequirePermission('floorPerson_update')
  async personStatus(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: Status) {
    return ok('Shop-floor person status changed', await this.run(who, (ctx) => this.people.setStatus(ctx, who, id, Number(body?.status), body?.reason)));
  }
}
