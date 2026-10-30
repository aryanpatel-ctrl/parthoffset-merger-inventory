import { Injectable } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, ne, notInArray, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { Ctx } from '../../db/db.service';
import { clientAddresses, clients } from '../../db/schema';
import { handCode, masterName, optionalText, statusOf, textOf } from './domain/fields';
import { Address, AddressInput, checkAddresses, checkEmail, checkPhone, gstDetails } from './domain/parties';
import { MasterCodesService } from './master-codes.service';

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
  addresses?: AddressInput[];
}

const FIELDS = ['name', 'mailingName', 'gstRegistrationType', 'gstin', 'pan', 'stateCode', 'taxId', 'phone', 'email', 'website',
  'contactName', 'contactPhone', 'contactEmail'] as const;

/** An address without its id: what the change documents compare and keep */
const content = ({ id: _id, ...a }: Address) => a;

/**
 * Clients (SAP: business partner as customer; Dynamics 365: customers): GST details checked as for suppliers (a
 * registered client's GSTIN with its check character, the PAN and GST state from it); one active client per email
 * (the current app's client form refuses a second client with the same email); two clients may share a GSTIN, as in
 * the current app (its form only warns: the list finds them by GSTIN); an office and up to three factory addresses
 * where orders are delivered. Codes from the tenant's pattern (Parth Offset: PARC0001).
 */
@Injectable()
export class ClientsService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
  ) {}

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
    };
  }

  /** One active client per email: the refusal names the client that has it */
  private async assertEmailFree(ctx: Ctx, email: string | null, exceptId?: string) {
    if (!email) return;
    const [other] = await ctx.tx.select({ code: clients.code, name: clients.name }).from(clients)
      .where(and(sql`lower(${clients.email}) = ${email}`, eq(clients.status, 1), exceptId ? ne(clients.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`Email ${email} is already client ${other.code} (${other.name})`, 409);
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: clients.id }).from(clients).where(eq(clients.code, code)).limit(1)).length > 0;
  }

  /** The code a new client would get now (for the form; saving may give another if someone saves first) */
  nextCode(ctx: Ctx) {
    return this.codes.peek(ctx, 'client', (c) => this.taken(ctx, c));
  }

  private async saveAddresses(ctx: Ctx, clientId: string, addresses: Address[]) {
    const kept = addresses.filter((a) => a.id).map((a) => a.id as string);
    await ctx.tx.delete(clientAddresses).where(and(eq(clientAddresses.clientId, clientId), kept.length ? notInArray(clientAddresses.id, kept) : undefined));
    for (const [position, a] of addresses.entries()) {
      const { id, ...fields } = a;
      if (id) await ctx.tx.update(clientAddresses).set({ ...fields, position }).where(and(eq(clientAddresses.id, id), eq(clientAddresses.clientId, clientId)));
      else await ctx.tx.insert(clientAddresses).values({ tenantId: ctx.tenantId, clientId, ...fields, position });
    }
  }

  async create(ctx: Ctx, input: ClientInput) {
    const v = this.values(input);
    const addresses = checkAddresses(input.addresses).map((a) => ({ ...a, id: null }));
    await this.assertEmailFree(ctx, v.email);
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
    return this.get(ctx, row.id);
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
    const v = this.values({
      ...before,
      ...(gstinChanged && input.pan === undefined ? { pan: null } : {}),
      ...(followsGstin ? { gstRegistrationType: undefined } : {}),
      ...input,
    });
    let addresses: Address[] = before.addresses;
    if (input.addresses !== undefined) {
      addresses = checkAddresses(input.addresses);
      const unknown = addresses.filter((a) => a.id && !before.addresses.some((b) => b.id === a.id));
      if (unknown.length) throw new DomainError(`Address ${unknown[0].id} is not one of this client's: send a new address without an id`, 422);
    }
    if (v.email !== before.email) await this.assertEmailFree(ctx, v.email, id);
    const changes = diff({ ...before, addresses: before.addresses.map(content) }, { ...v, addresses: addresses.map(content) }, [...FIELDS, 'addresses']);
    if (!changes.length) return before;
    await ctx.tx.update(clients).set({ ...v, updatedAt: new Date() }).where(eq(clients.id, id));
    if (changes.some((c) => c.field === 'addresses')) await this.saveAddresses(ctx, id, addresses);
    await this.audit.record(ctx, { docType: 'CLIENT', docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /** Active (1) or inactive (0): an inactive client stays on old documents but can't be chosen on new ones */
  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: string) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertEmailFree(ctx, before.email, id);
    await ctx.tx.update(clients).set({ status: to, updatedAt: new Date() }).where(eq(clients.id, id));
    await this.audit.record(ctx, { docType: 'CLIENT', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(clients).where(eq(clients.id, id)).limit(1);
    if (!row) throw new DomainError('Client not found', 404);
    const addresses = await ctx.tx.select().from(clientAddresses).where(eq(clientAddresses.clientId, id)).orderBy(asc(clientAddresses.position));
    const { tenantId: _t, createdBy: _c, ...rest } = row;
    return {
      ...rest,
      addresses: addresses.map(({ tenantId: _at, clientId: _ac, position: _p, ...a }): Address => ({ ...a, kind: a.kind as Address['kind'] })),
    };
  }

  /** Several clients by id (this tenant's only) */
  async getMany(ctx: Ctx, ids: string[]) {
    if (!ids.length) return [];
    return ctx.tx.select({ id: clients.id, code: clients.code, name: clients.name, status: clients.status }).from(clients).where(inArray(clients.id, ids));
  }

  async list(ctx: Ctx, query: { q?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = textOf(query.q);
    const where = and(
      query.status === 'all' ? undefined : eq(clients.status, query.status === '0' ? 0 : 1),
      q ? or(ilike(clients.code, `%${q}%`), ilike(clients.name, `%${q}%`), ilike(clients.mailingName, `%${q}%`), ilike(clients.gstin, `%${q}%`),
        ilike(clients.pan, `%${q}%`), ilike(clients.email, `%${q}%`)) : undefined,
    );
    const rows = await ctx.tx.select({
      id: clients.id, code: clients.code, name: clients.name, mailingName: clients.mailingName, gstin: clients.gstin, stateCode: clients.stateCode,
      phone: clients.phone, email: clients.email, status: clients.status,
      // The office's city (else the first factory's), for the list
      city: sql<string | null>`(select a.city from client_addresses a where a.client_id = clients.id order by (a.kind = 'office') desc, a.position limit 1)`,
    }).from(clients).where(where).orderBy(asc(clients.name), asc(clients.code)).limit(paging.limit).offset(paging.offset);
    const [{ total }] = await ctx.tx.select({ total: sql<number>`count(*)::int` }).from(clients).where(where);
    return paged(rows, total, paging);
  }
}
