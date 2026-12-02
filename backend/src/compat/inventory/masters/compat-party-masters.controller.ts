import { Body, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { inArray } from 'drizzle-orm';
import { AuditService } from '../../../core/audit/audit.service';
import { assertCan, Principal } from '../../../core/authz/authz';
import { Ctx, DbService } from '../../../db/db.service';
import { addresses, clients, contacts, paymentTerms, paymentTermsTemplates, suppliers, users } from '../../../db/schema';
import { Auth, RequirePermission, SignedIn } from '../../../modules/auth/auth.guard';
import { ADDRESS_TYPES, CONTACT_PURPOSES, PartyKind } from '../../../modules/masters/domain/contacts';
import { AddressContactsService } from '../../../modules/masters/address-contacts.service';
import { PaymentTermsService } from '../../../modules/masters/payment-terms.service';
import { DUE_DATE_BASED_ON } from '../../../modules/purchasing/domain/payment-terms';
import { CompatController, CompatError, oldOk } from '../../compat-http';
import { platformId } from '../../compat-ids';
import { mongoIds } from '../../compat-shapes';
import { read, run } from '../shared';
import { masterListAsk, pageOfRows } from '../stock/master-list-ask';

type Body = Record<string, unknown>;
const reasonOf = (body: Body) => (typeof body?.reason === 'string' ? body.reason : undefined);

/** A record with its change history (what changed, why, by whom, when), oldest first */
const withHistory = async <T extends { id: string }>(ctx: Ctx, audit: AuditService, row: T) => {
  const changes = await audit.history(ctx, row.id);
  const ids = [...new Set(changes.flatMap((c) => (c.userId ? [c.userId] : [])))];
  const names = new Map(ids.length ? (await ctx.tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  return { ...row, history: changes.map((c) => ({ action: c.action, changes: c.changes, reason: c.reason, by: c.userId ? names.get(c.userId) ?? null : null, at: c.at })) };
};

/**
 * The Payment Term options (the active terms, the Due Date Based On words): for the Payment Term form and a template's
 * rows, so their readers and makers; not a form's own list (no other form picks a Payment Term)
 */
const TERM_OPTION_READERS = ['paymentTerm_read', 'paymentTerm_create', 'paymentTerm_update', 'paymentTermsTemplate_read', 'paymentTermsTemplate_create', 'paymentTermsTemplate_update'];

/**
 * Payment Term (report 2026-12-01 item 12; ERPNext), on PaymentTermsService: the Job Sheet style list (?filter= on
 * termStatus), one with its history, add, change, disable / enable; GET options (the active ones, for a template's
 * rows), with the Due Date Based On words. Rights: paymentTerm_read, paymentTerm_create, paymentTerm_update
 */
@CompatController('inventory/payment-terms')
export class CompatPaymentTermsController {
  constructor(private readonly db: DbService, private readonly terms: PaymentTermsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, paymentTerms, id, 'Payment Term not found (removed in the meantime?). Reload the page.'); }
  private input(body: Body) {
    return {
      paymentTermName: body?.paymentTermName, invoicePortion: body?.invoicePortion, dueDateBasedOn: body?.dueDateBasedOn, creditDays: body?.creditDays, creditMonths: body?.creditMonths,
      description: body?.description, reason: reasonOf(body),
    };
  }

  @Get()
  @RequirePermission('paymentTerm_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'termStatus');
    return oldOk('Payment Terms', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.terms.listTerms(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  @Get('options')
  @RequirePermission(TERM_OPTION_READERS)
  async options(@Auth() who: Principal) {
    return oldOk('Payment Terms', await read(this.db, who, async (ctx) => ({ terms: mongoIds(await this.terms.termOptions(ctx)), dueDateBasedOn: DUE_DATE_BASED_ON })));
  }

  @Get(':id')
  @RequirePermission('paymentTerm_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Payment Term', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.terms.getTerm(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('paymentTerm_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Payment Term added', await run(this.db, who, async (ctx) => mongoIds(await this.terms.createTerm(ctx, this.input(body)))));
  }

  @Put(':id')
  @RequirePermission('paymentTerm_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Payment Term saved', await run(this.db, who, async (ctx) => mongoIds(await this.terms.updateTerm(ctx, await this.idOf(ctx, id), this.input(body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('paymentTerm_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Payment Term status changed', await run(this.db, who, async (ctx) => mongoIds(await this.terms.setTermStatus(ctx, await this.idOf(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}

/**
 * Payment Terms Template (report 2026-12-01 item 12; ERPNext), on PaymentTermsService: the Job Sheet style list (?filter=
 * on templateStatus), one with its Payment Terms rows and history, add, change (the rows sent replace its rows; its code
 * stays), disable / enable. The Supplier, Client, RFQ and PO forms' box: GET options (active ones, anyone signed in).
 * Rights: paymentTermsTemplate_read, paymentTermsTemplate_create, paymentTermsTemplate_update
 */
@CompatController('inventory/payment-terms-templates')
export class CompatPaymentTermsTemplatesController {
  constructor(private readonly db: DbService, private readonly terms: PaymentTermsService, private readonly audit: AuditService) {}
  private idOf(ctx: Ctx, id: string) { return platformId(ctx.tx, paymentTermsTemplates, id, 'Payment Terms Template not found (removed in the meantime?). Reload the page.'); }
  private async input(ctx: Ctx, body: Body) {
    const rows = Array.isArray(body?.terms) ? body.terms as Body[] : undefined;
    const terms = rows ? await Promise.all(rows.map(async (r) => ({
      ...r, paymentTermId: typeof r?.paymentTermId === 'string' && r.paymentTermId ? await platformId(ctx.tx, paymentTerms, r.paymentTermId, 'Payment Term not found. Reload the page.') : r?.paymentTermId,
    }))) : body?.terms;
    return { code: body?.code, templateName: body?.templateName, allocatePaymentBasedOnPaymentTerms: body?.allocatePaymentBasedOnPaymentTerms, description: body?.description, terms, reason: reasonOf(body) };
  }

  @Get()
  @RequirePermission('paymentTermsTemplate_read')
  async list(@Auth() who: Principal, @Query() query: Body) {
    const ask = masterListAsk(query, 'templateStatus');
    return oldOk('Payment Terms Templates', await read(this.db, who, async (ctx) => {
      const rows = mongoIds(await this.terms.listTemplates(ctx, { statuses: ask.statuses, q: ask.q }));
      return ask.layout ? pageOfRows(rows, query) : rows;
    }));
  }

  @Get('options')
  @SignedIn()
  async options(@Auth() who: Principal) { return oldOk('Payment Terms Templates', await read(this.db, who, async (ctx) => mongoIds(await this.terms.templateOptions(ctx)))); }

  @Get(':id')
  @RequirePermission('paymentTermsTemplate_read')
  async one(@Auth() who: Principal, @Param('id') id: string) {
    return oldOk('Payment Terms Template', await read(this.db, who, async (ctx) => mongoIds(await withHistory(ctx, this.audit, await this.terms.getTemplate(ctx, await this.idOf(ctx, id))))));
  }

  @Post()
  @RequirePermission('paymentTermsTemplate_create')
  async create(@Auth() who: Principal, @Body() body: Body) {
    return oldOk('Payment Terms Template added', await run(this.db, who, async (ctx) => mongoIds(await this.terms.createTemplate(ctx, await this.input(ctx, body)))));
  }

  @Put(':id')
  @RequirePermission('paymentTermsTemplate_update')
  async update(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Payment Terms Template saved', await run(this.db, who, async (ctx) => mongoIds(await this.terms.updateTemplate(ctx, await this.idOf(ctx, id), await this.input(ctx, body)))));
  }

  @Post(':id/status')
  @HttpCode(200)
  @RequirePermission('paymentTermsTemplate_update')
  async status(@Auth() who: Principal, @Param('id') id: string, @Body() body: Body) {
    return oldOk('Payment Terms Template status changed', await run(this.db, who, async (ctx) => mongoIds(await this.terms.setTemplateStatus(ctx, await this.idOf(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}

const kindOf = (value: string): PartyKind => {
  if (value === 'supplier' || value === 'client') return value;
  throw new CompatError(404, 'Addresses and contacts are kept for a supplier or a client');
};
/** At the route: either party's right; then the kind's own, checked by assertAny below */
const PARTY_READERS = ['supplier_read', 'client_read'];
const PARTY_EDITORS = ['supplier_update', 'client_update'];
/** The rights of the party's own record: a supplier's (a vendor is a supplier), a client's */
const assertAny = (who: Principal, kind: PartyKind, what: 'read' | 'update') => {
  const words = what === 'read' ? `see this ${kind}'s addresses and contacts` : `change this ${kind}'s addresses and contacts`;
  if (kind === 'client' && what === 'read') assertCan(who, 'client_read', undefined, words);
  else if (kind === 'client') assertCan(who, 'client_update', undefined, words);
  else if (what === 'read') assertCan(who, 'supplier_read', undefined, words);
  else assertCan(who, 'supplier_update', undefined, words);
};

/**
 * A supplier's or a client's Address & Contacts (report 2026-12-01 item 13; ERPNext's section of the Supplier and
 * Customer forms), on AddressContactsService:
 *   GET  address-contacts/:kind/:partyId                               { addresses, contacts, addressTypes, purposes }
 *   POST address-contacts/:kind/:partyId/addresses                     ERPNext's Address fields, isPrimaryAddress
 *   PUT  address-contacts/:kind/:partyId/addresses/:id                 the same, any of them
 *   POST address-contacts/:kind/:partyId/addresses/:id/status          { status: 0 | 1, reason }
 *   POST / PUT / POST status  address-contacts/:kind/:partyId/contacts[/:id[/status]]   ERPNext's Contact fields,
 *        purposes, addressId (one of the party's), isPrimaryContact
 * Rights: the party's own (supplier_read, client_read to see; supplier_update, client_update to change)
 */
@CompatController('address-contacts')
export class CompatAddressContactsController {
  constructor(private readonly db: DbService, private readonly service: AddressContactsService) {}

  private partyId(ctx: Ctx, kind: PartyKind, id: string) { return platformId(ctx.tx, kind === 'supplier' ? suppliers : clients, id, `${kind === 'supplier' ? 'Supplier' : 'Client'} not found. Reload the page.`); }
  private addressId(ctx: Ctx, id: string) { return platformId(ctx.tx, addresses, id, 'Address not found (removed in the meantime?). Reload the page.'); }
  private contactId(ctx: Ctx, id: string) { return platformId(ctx.tx, contacts, id, 'Contact not found (removed in the meantime?). Reload the page.'); }
  private addressInput(body: Body) {
    const keys = ['addressTitle', 'addressType', 'addressLine1', 'addressLine2', 'city', 'district', 'state', 'pincode', 'country', 'gstin', 'phone', 'emailId', 'isShippingAddress', 'isPrimaryAddress'];
    return { ...Object.fromEntries(keys.map((k) => [k, body?.[k]])), reason: reasonOf(body) };
  }
  private async contactInput(ctx: Ctx, body: Body) {
    const keys = ['firstName', 'lastName', 'designation', 'emailId', 'phone', 'mobileNo', 'purposes', 'isPrimaryContact'];
    const addressId = typeof body?.addressId === 'string' && body.addressId ? await this.addressId(ctx, body.addressId) : body?.addressId;
    return { ...Object.fromEntries(keys.map((k) => [k, body?.[k]])), addressId, reason: reasonOf(body) };
  }

  @Get(':kind/:partyId')
  @RequirePermission(PARTY_READERS)
  async list(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'read');
    return oldOk('Address & Contacts', await read(this.db, who, async (ctx) => ({
      ...mongoIds(await this.service.addressContacts(ctx, kind, await this.partyId(ctx, kind, partyId))),
      addressTypes: ADDRESS_TYPES, purposes: Object.entries(CONTACT_PURPOSES).map(([value, label]) => ({ value, label })),
    })));
  }

  @Post(':kind/:partyId/addresses')
  @RequirePermission(PARTY_EDITORS)
  async addAddress(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Address added', await run(this.db, who, async (ctx) => mongoIds(await this.service.addAddress(ctx, kind, await this.partyId(ctx, kind, partyId), this.addressInput(body)))));
  }

  @Put(':kind/:partyId/addresses/:id')
  @RequirePermission(PARTY_EDITORS)
  async updateAddress(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Param('id') id: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Address saved', await run(this.db, who, async (ctx) => mongoIds(await this.service.updateAddress(ctx, kind, await this.partyId(ctx, kind, partyId), await this.addressId(ctx, id), this.addressInput(body)))));
  }

  @Post(':kind/:partyId/addresses/:id/status')
  @HttpCode(200)
  @RequirePermission(PARTY_EDITORS)
  async addressStatus(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Param('id') id: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Address status changed', await run(this.db, who, async (ctx) => mongoIds(await this.service.setAddressStatus(ctx, kind, await this.partyId(ctx, kind, partyId), await this.addressId(ctx, id), Number(body?.status), reasonOf(body)))));
  }

  @Post(':kind/:partyId/contacts')
  @RequirePermission(PARTY_EDITORS)
  async addContact(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Contact added', await run(this.db, who, async (ctx) => mongoIds(await this.service.addContact(ctx, kind, await this.partyId(ctx, kind, partyId), await this.contactInput(ctx, body)))));
  }

  @Put(':kind/:partyId/contacts/:id')
  @RequirePermission(PARTY_EDITORS)
  async updateContact(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Param('id') id: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Contact saved', await run(this.db, who, async (ctx) => mongoIds(await this.service.updateContact(ctx, kind, await this.partyId(ctx, kind, partyId), await this.contactId(ctx, id), await this.contactInput(ctx, body)))));
  }

  @Post(':kind/:partyId/contacts/:id/status')
  @HttpCode(200)
  @RequirePermission(PARTY_EDITORS)
  async contactStatus(@Auth() who: Principal, @Param('kind') kindText: string, @Param('partyId') partyId: string, @Param('id') id: string, @Body() body: Body) {
    const kind = kindOf(kindText);
    assertAny(who, kind, 'update');
    return oldOk('Contact status changed', await run(this.db, who, async (ctx) => mongoIds(await this.service.setContactStatus(ctx, kind, await this.partyId(ctx, kind, partyId), await this.contactId(ctx, id), Number(body?.status), reasonOf(body)))));
  }
}
