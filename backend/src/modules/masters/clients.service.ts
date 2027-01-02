import { SettingsService } from '../../core/settings/settings.service';
import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, asc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { clients } from '../../db/schema';
import { ClientAddressRow, clientAddressesOf, writeClientAddresses } from './address-views';
import { handCode } from './domain/fields';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { Address, AddressInput, checkAddresses, CLIENT_MAX_FACTORIES, clientStateCode, gstDetails, MAX_FACTORIES } from './domain/parties';
import { checkEmail, checkPhone } from '../../common/fields';
import { AddressUsageHooks } from './address-usage-hooks';
import { MasterCodesService } from './master-codes.service';
import { PaymentTermsService } from './payment-terms.service';
import { PriceListsService } from './item-prices.service';

export interface ClientInput {
  code?: string;
  name?: string;
  mailingName?: string | null;
  gstRegistrationType?: string;
  gstin?: string | null;
  pan?: string | null;
  taxId?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  /** Rupees; empty: no limit */
  creditLimit?: number | string | null;
  /** Its jobs' waste sheets never set up another job, nor another job's its own */
  wasteOwnJobOnly?: boolean | string | null;
  /** Its Payment Terms Template: an active one's id, code or name; null: none */
  paymentTermsTemplateId?: string | null;
  /** Its default Price List (ERPNext Customer.default_price_list): an enabled selling list's id; null: none (the selling setting's) */
  defaultPriceListId?: string | null;
  addresses?: AddressInput[];
}

/** A credit limit: rupees, 0 or more, to the paisa; empty is no limit */
const creditLimitOf = (value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1e15) throw new DomainError('The credit limit is an amount of 0 or more (rupees), or empty for no limit', 422);
  return n.toFixed(2);
};

const FIELDS = ['name', 'mailingName', 'gstRegistrationType', 'gstin', 'pan', 'stateCode', 'taxId', 'phone', 'email', 'website',
  'contactName', 'contactPhone', 'contactEmail', 'creditLimit', 'wasteOwnJobOnly', 'paymentTermsTemplateId', 'defaultPriceListId'] as const;

/** An address as the client form keeps it (address-views' row without the link's own fields) */
const asAddress = ({ clientId: _c, position: _p, status: _s, addressType: _t, isPrimary: _i, ...a }: ClientAddressRow): Address => a;

/** An address without its id: what the change documents compare and keep */
const content = ({ id: _id, ...a }: Address) => a;

/**
 * Clients (SAP: business partner as customer; Dynamics 365: customers): GST details checked as for suppliers (a
 * registered client's GSTIN with its check character, the PAN and GST state from it); the GST state is always known
 * (the place of supply): from the GSTIN, else the state of its billing address (the office, else the first; owner
 * decision 2026-10-31), none for an overseas client (export). A GSTIN or email another active client has is saved with
 * a warning naming that client (SAP's business partner duplicate check: a warning, not a refusal; one company's
 * divisions may share both). An office and up to three factory addresses where orders are delivered. Codes from the
 * tenant's pattern (Parth Offset: PARC0001).
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly addressUsage: AddressUsageHooks,
    private readonly settings: SettingsService,
    private readonly terms: PaymentTermsService,
    private readonly priceLists: PriceListsService,
  ) {}

  /** How many factory addresses a client may have (setting masters.client_max_factories) */
  private async maxFactories(ctx: Ctx) {
    return (await this.settings.get<number>(ctx, CLIENT_MAX_FACTORIES)).value ?? MAX_FACTORIES;
  }

  private values(input: ClientInput) {
    return {
      name: masterName(input.name, 'A client'),
      mailingName: optionalText(input.mailingName, 'Mailing name', 200),
      ...gstDetails(input),
      phone: checkPhone(input.phone, 'phone'),
      email: checkEmail(input.email, 'email'),
      website: optionalText(input.website, 'Website', 200),
      contactName: optionalText(input.contactName, 'Contact name', 100),
      contactPhone: checkPhone(input.contactPhone, 'contact phone'),
      contactEmail: checkEmail(input.contactEmail, 'contact email'),
      creditLimit: creditLimitOf(input.creditLimit),
      wasteOwnJobOnly: input.wasteOwnJobOnly === true || input.wasteOwnJobOnly === 'true',
    };
  }

  /**
   * Other active clients with this GSTIN or email, as warnings (for the form while typing, and with every save that
   * sets one): 'GSTIN … is also client PARC0003 (…)'
   */
  async duplicates(ctx: Ctx, { gstin, email, exceptId }: { gstin?: string | null; email?: string | null; exceptId?: string | null }): Promise<string[]> {
    const warnings: string[] = [];
    const g = textOf(gstin)?.toUpperCase();
    const e = textOf(email)?.toLowerCase();
    for (const [what, value, column] of [['GSTIN', g, clients.gstin], ['Email', e, clients.email]] as const) {
      if (!value) continue;
      const others = await ctx.tx.select({ code: clients.code, name: clients.name }).from(clients)
        .where(and(sql`lower(${column}) = lower(${value})`, eq(clients.status, 1), exceptId ? ne(clients.id, exceptId) : undefined)).orderBy(asc(clients.code));
      if (others.length) warnings.push(`${what} ${value} is also ${others.length > 1 ? 'clients' : 'client'} ${others.map((o) => `${o.code} (${o.name})`).join(', ')}`);
    }
    return warnings;
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.code, code)).limit(1)).length > 0;
  }

  /** The code a new client would get now (for the form; saving may give another if someone saves first) */
  nextCode(ctx: Ctx) {
    return this.codes.peek(ctx, 'client', (c) => this.taken(ctx, c));
  }

  /** Its addresses written to Address / Contact / their links (0217: ERPNext's; address-views writeClientAddresses) */
  private async saveAddresses(ctx: Ctx, clientId: string, addresses: Address[]) {
    await writeClientAddresses(ctx, clientId, addresses, await clientAddressesOf(ctx, [clientId]));
  }

  async create(ctx: Ctx, input: ClientInput) {
    const v = {
      ...this.values(input), paymentTermsTemplateId: await this.terms.chosenTemplateId(ctx, input.paymentTermsTemplateId ?? null, null),
      defaultPriceListId: await this.priceLists.assertDefault(ctx, input.defaultPriceListId ?? null, 'selling'),
    };
    const addresses = checkAddresses(input.addresses, await this.maxFactories(ctx)).map((a) => ({ ...a, id: null }));
    // The place of supply: from the GSTIN, else the billing address's state (owner decision 2026-10-31)
    v.stateCode = clientStateCode(v, addresses);
    let code: string;
    if (textOf(input.code)) {
      code = handCode(textOf(input.code), 'Client');
      if (await this.taken(ctx, code)) throw new DomainError(`Client code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'client', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(clients).values({ tenantId: ctx.tenantId, code, ...v, createdBy: ctx.userId }).returning({ id: clients.id });
    await this.saveAddresses(ctx, row.id, addresses);
    await this.audit.record(ctx, { docType: 'CLIENT', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }] });
    return { ...(await this.get(ctx, row.id)), warnings: await this.duplicates(ctx, { gstin: v.gstin, email: v.email, exceptId: row.id }) };
  }

  /**
   * Addresses sent with an id are that address changed; without one, a new address; one left out is removed. Sent
   * again unchanged, nothing changes (their ids stay)
   */
  async update(ctx: Ctx, id: string, input: ClientInput & { reason?: string }) {
    const before = await this.get(ctx, id);
    if (textOf(input.code) && textOf(input.code).toUpperCase() !== before.code) throw new DomainError('A client\'s code can\'t change', 422);
    // A new GSTIN brings its own PAN (unless one is given with it); a GSTIN added or removed without a registration
    // type makes a registered or unregistered client the other (composition, SEZ and overseas stay as they are)
    const gstinChanged = input.gstin !== undefined;
    const followsGstin = gstinChanged && input.gstRegistrationType === undefined && ['registered', 'unregistered'].includes(before.gstRegistrationType);
    const v = {
      ...this.values({
        ...before,
        ...(gstinChanged && input.pan === undefined ? { pan: null } : {}),
        ...(followsGstin ? { gstRegistrationType: undefined } : {}),
        ...input,
      }),
      paymentTermsTemplateId: await this.terms.chosenTemplateId(ctx, input.paymentTermsTemplateId, before.paymentTermsTemplateId),
      defaultPriceListId: input.defaultPriceListId === undefined ? before.defaultPriceListId : await this.priceLists.assertDefault(ctx, input.defaultPriceListId, 'selling', before.defaultPriceListId),
    };
    let addresses: Address[] = before.addresses;
    if (input.addresses !== undefined) {
      addresses = checkAddresses(input.addresses, await this.maxFactories(ctx));
      const unknown = addresses.filter((a) => a.id && !before.addresses.some((b) => b.id === a.id));
      if (unknown.length) throw new DomainError(`Address ${unknown[0].id} is not one of this client's: send a new address without an id`, 422);
      // An address an order delivers to stays on the client (the order names it; SAP: an address in use is kept)
      const dropped = before.addresses.filter((b) => b.id && !addresses.some((a) => a.id === b.id));
      const used = await this.addressUsage.usedBy(ctx, dropped.map((d) => d.id as string));
      const first = dropped.find((d) => used.has(d.id as string));
      if (first) {
        const numbers = used.get(first.id as string) as string[];
        throw new DomainError(`The address ${first.name || (first.kind === 'office' ? 'of the office' : first.address)} is where ${numbers.join(', ')} ${numbers.length > 1 ? 'deliver' : 'delivers'}: it stays on the client (edit it instead of taking it off)`, 409);
      }
    }
    v.stateCode = clientStateCode(v, addresses);
    const changes = diff({ ...before, addresses: before.addresses.map(content) }, { ...v, addresses: addresses.map(content) }, [...FIELDS, 'addresses']);
    if (!changes.length) return { ...before, warnings: [] };
    await ctx.tx.update(clients).set({ ...v, updatedAt: new Date() }).where(eq(clients.id, id));
    if (changes.some((c) => c.field === 'addresses')) await this.saveAddresses(ctx, id, addresses);
    await this.audit.record(ctx, { docType: 'CLIENT', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    // Warned when this save sets a GSTIN or email another active client has
    const set = { gstin: v.gstin !== before.gstin ? v.gstin : null, email: v.email !== before.email ? v.email : null };
    return { ...(await this.get(ctx, id)), warnings: await this.duplicates(ctx, { ...set, exceptId: id }) };
  }

  /** Active (1) or inactive (0): an inactive client stays on old documents but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return { ...before, warnings: [] };
    await ctx.tx.update(clients).set({ status: to, updatedAt: new Date() }).where(eq(clients.id, id));
    await this.audit.record(ctx, { docType: 'CLIENT', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    // Made active again: warned when another active client has its GSTIN or email
    return { ...(await this.get(ctx, id)), warnings: to === 1 ? await this.duplicates(ctx, { gstin: before.gstin, email: before.email, exceptId: id }) : [] };
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(clients).where(eq(clients.id, id)).limit(1);
    if (!row) throw new DomainError('Client not found', 404);
    const addresses = await clientAddressesOf(ctx, [id], { activeOnly: true });
    const { tenantId: _t, createdBy: _c, ...rest } = row;
    return { ...rest, addresses: addresses.map(asAddress) };
  }

  /**
   * The addresses of several clients at once, in their order (a list that shows them: the current app's client list
   * and dropdown carry the office and factory addresses the order forms deliver to)
   */
  async addressesOf(ctx: Ctx, clientIds: string[]): Promise<Map<string, Address[]>> {
    const out = new Map<string, Address[]>(clientIds.map((id) => [id, []]));
    if (!clientIds.length) return out;
    // The disabled ones too: an order that delivers to one still reads its words
    for (const a of await clientAddressesOf(ctx, clientIds)) out.get(a.clientId)?.push(asAddress(a));
    return out;
  }

  /** Several clients by id as `get` gives each, in two reads (this tenant's only: one that is gone is left out) */
  async getMany(ctx: Ctx, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = await ctx.tx.select().from(clients).where(inArray(clients.id, unique));
    const addresses = await this.addressesOf(ctx, unique);
    return rows.map(({ tenantId: _t, createdBy: _c, ...rest }) => ({ ...rest, addresses: addresses.get(rest.id) ?? [] }));
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(clients.status, query.status === '0' ? 0 : 1),
      q ? or(ilike(clients.code, likeText(q)), ilike(clients.name, likeText(q)), ilike(clients.mailingName, likeText(q)), ilike(clients.gstin, likeText(q)),
        ilike(clients.pan, likeText(q)), ilike(clients.email, likeText(q))) : undefined,
    );
    const rows = await ctx.tx.select({
      id: clients.id, code: clients.code, name: clients.name, mailingName: clients.mailingName, gstin: clients.gstin, stateCode: clients.stateCode,
      phone: clients.phone, email: clients.email, status: clients.status,
      // The office's city (else the first factory's), for the list
      city: sql<string | null>`(select a.city from dynamic_links l join addresses a on a.id = l.address_id where l.client_id = clients.id and a.status = 1
        order by (a.address_type in ('Office', 'Billing')) desc, l.position limit 1)`,
    }).from(clients).where(where).orderBy(asc(clients.name), asc(clients.code)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(clients).where(where);
    return paged(rows, total, paging);
  }
}
