import { PARTY_PICKERS, pickedParties, pickerList } from './pick';
import { Body, Get, Param, Post, Put, Query } from '@nestjs/common';
import type { Principal } from '../../../core/authz/authz';
import { DbService } from '../../../db/db.service';
import { suppliers } from '../../../db/schema';
import { Auth, RequirePermission } from '../../../modules/auth/auth.guard';
import { SuppliersService } from '../../../modules/masters/suppliers.service';
import { CompatController, oldOk } from '../../compat-http';
import { idIn, read, run } from '../shared';
import { editParty, supplierAnswer } from './compat-supplier.controller';
import { partyDropdown, partyPage } from './master-pages';
import { consentWanted, oldVendor, vendorInput } from './old-masters';

type Body = Record<string, unknown>;

/**
 * The Vendor master as the current app's /admin/vendor routes (main:backend/modules/master/routes/vendor.routes.js). The
 * platform has no separate Vendor master (owner decision 2026-10-30): a vendor is a supplier with the role tooling,
 * made here with that role, in the suppliers' one code series (SuppliersService: PARS…/SUP…, not the current PARV…).
 * Rights: the platform's supplier_read / supplier_create / supplier_update (the current app's vendor_* keys have no
 * platform right of their own; its list, /dropdown and /next-code were open to any signed-in user).
 * Not kept: the vendor's machine (machineId). A GSTIN already on an active supplier is refused (one active supplier
 * per GSTIN): that supplier needs the tooling role instead.
 */
@CompatController('vendor')
export class CompatVendorController {
  constructor(private readonly db: DbService, private readonly suppliers: SuppliersService) {}

  /** The list; the app shell's preload with supplier_pick only: the active vendors' names and codes (pickerList) */
  @Get()
  @RequirePermission(PARTY_PICKERS)
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = pickerList(who, 'supplier_read', query);
    const page = await read(this.db, who, (ctx) => partyPage(ctx, this.suppliers, ask.query, 'tooling', oldVendor));
    return oldOk('Vendors fetched successfully', ask.full ? page : { ...page, data: pickedParties(who, page.data) });
  }

  @Get('dropdown')
  @RequirePermission(PARTY_PICKERS)
  async dropdown(@Auth() who: Principal, @Query() query: Body) {
    return oldOk('Vendors fetched for dropdown', pickedParties(who, await read(this.db, who, (ctx) => partyDropdown(ctx, this.suppliers, query, 'tooling', oldVendor))));
  }

  @Get('next-code')
  @RequirePermission('supplier_create')
  async nextCode(@Auth() who: Principal) {
    return oldOk('Next vendor ID generated successfully', { vendorCode: await read(this.db, who, (ctx) => this.suppliers.nextCode(ctx)) });
  }

  @Post()
  @RequirePermission('supplier_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Vendor created successfully', await run(this.db, who, async (ctx) => {
      const made = await this.suppliers.create(ctx, vendorInput(body || {}));
      if (consentWanted(body || {}) === true) await this.suppliers.setWhatsappConsent(ctx, made.id, true);
      return supplierAnswer(ctx, made.id, oldVendor);
    }));
  }

  @Get(':id')
  @RequirePermission('supplier_read')
  async get(@Auth() who: Principal, @Param('id') rawId: string) {
    return oldOk('Vendor fetched successfully', await read(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Vendor not found');
      return supplierAnswer(ctx, (await this.suppliers.get(ctx, id)).id, oldVendor);
    }));
  }

  @Put(':id')
  @RequirePermission('supplier_update')
  async update(@Auth() who: Principal, @Param('id') rawId: string, @Body() body: Body) {
    return oldOk('Vendor updated successfully', await run(this.db, who, async (ctx) => {
      const id = await idIn(ctx.tx, suppliers, rawId, 'Vendor not found');
      const before = await this.suppliers.get(ctx, id);
      await editParty(ctx, this.suppliers, id, body || {}, vendorInput(body || {}, before) as Record<string, unknown>);
      return supplierAnswer(ctx, id, oldVendor);
    }));
  }
}
