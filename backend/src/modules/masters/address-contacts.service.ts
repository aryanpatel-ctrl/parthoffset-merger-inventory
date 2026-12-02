import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { SettingsService } from '../../core/settings/settings.service';
import { optionalText, statusOf, textOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { addresses, clients, contacts, dynamicLinks, suppliers } from '../../db/schema';
import { AddressInput, addressValues, ContactInput, contactValues, OFFICE_TYPES, PartyKind } from './domain/contacts';
import { CLIENT_MAX_FACTORIES, MAX_FACTORIES } from './domain/parties';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOC: Record<PartyKind, string> = { supplier: 'SUPPLIER', client: 'CLIENT' };
const WORD: Record<PartyKind, string> = { supplier: 'Supplier', client: 'Client' };

export type AddressRow = {
  id: string; addressTitle: string | null; addressType: string; addressLine1: string; addressLine2: string | null; city: string | null; district: string | null; state: string | null;
  pincode: string | null; country: string; gstin: string | null; phone: string | null; emailId: string | null; isShippingAddress: boolean; status: number;
  isPrimaryAddress: boolean; position: number; display: string; parties: number; updatedAt: Date;
};
export type ContactRow = {
  id: string; firstName: string; lastName: string | null; fullName: string; designation: string | null; emailId: string | null; phone: string | null; mobileNo: string | null;
  purposes: string[]; addressId: string | null; status: number; isPrimaryContact: boolean; position: number; updatedAt: Date;
};

/** An address in one line: "4 Mill Road, Vapi, Gujarat 396195, India" */
const displayOf = (a: { addressLine1: string; addressLine2: string | null; city: string | null; state: string | null; pincode: string | null; country: string }) =>
  [a.addressLine1, a.addressLine2, a.city, [a.state, a.pincode].filter(Boolean).join(' ') || null, a.country].filter(Boolean).join(', ');

/**
 * A supplier's or a client's Address & Contacts (ERPNext: Address and Contact with their Links; report 2026-12-01 item 13;
 * 0217). An address or contact is linked to the party (dynamic_links); its primary address and primary contact are
 * marked on the link, one each per party (the database's unique index): marking one takes the mark off the other, and
 * the first active one of a party becomes its primary by itself. Disabled, never deleted (a disabled one is no longer
 * primary). Kept on the party's own record: its change history says what changed. A client keeps one office (Office or
 * Billing) and the factory addresses the setting masters.client_max_factories allows, as its form. The party's single
 * fields (Concern Person, a supplier's Office / Factory Address) follow by the database
 */
@Injectable()
export class AddressContactsService {
  constructor(private readonly audit: AuditService, private readonly settings: SettingsService) {}

  private partyCol(kind: PartyKind) { return kind === 'supplier' ? dynamicLinks.supplierId : dynamicLinks.clientId; }

  private async assertParty(ctx: Ctx, kind: PartyKind, partyId: string) {
    const table = kind === 'supplier' ? suppliers : clients;
    const [row] = await ctx.tx.select({ id: table.id }).from(table).where(eq(table.id, partyId)).limit(1);
    if (!row) throw new DomainError(`${WORD[kind]} not found`, 404);
  }

  async addresses(ctx: Ctx, kind: PartyKind, partyId: string): Promise<AddressRow[]> {
    await this.assertParty(ctx, kind, partyId);
    const rows = await ctx.tx.select({
      a: addresses, isPrimaryAddress: dynamicLinks.isPrimary, position: dynamicLinks.position,
      parties: sql<number>`(select count(*)::int from dynamic_links x where x.address_id = ${qualified(addresses.id)})`,
    }).from(dynamicLinks).innerJoin(addresses, eq(addresses.id, dynamicLinks.addressId))
      .where(and(eq(this.partyCol(kind), partyId), eq(dynamicLinks.parentType, 'address')))
      .orderBy(desc(addresses.status), desc(dynamicLinks.isPrimary), asc(dynamicLinks.position), asc(addresses.createdAt));
    return rows.map(({ a: { tenantId: _t, createdBy: _c, createdAt: _a, ...a }, isPrimaryAddress, position, parties }) => ({ ...a, isPrimaryAddress, position, parties, display: displayOf(a) }));
  }

  async contacts(ctx: Ctx, kind: PartyKind, partyId: string): Promise<ContactRow[]> {
    await this.assertParty(ctx, kind, partyId);
    const rows = await ctx.tx.select({ c: contacts, isPrimaryContact: dynamicLinks.isPrimary, position: dynamicLinks.position }).from(dynamicLinks)
      .innerJoin(contacts, eq(contacts.id, dynamicLinks.contactId))
      .where(and(eq(this.partyCol(kind), partyId), eq(dynamicLinks.parentType, 'contact')))
      .orderBy(desc(contacts.status), desc(dynamicLinks.isPrimary), asc(contacts.firstName), asc(contacts.createdAt));
    return rows.map(({ c: { tenantId: _t, createdBy: _c, createdAt: _a, ...c }, isPrimaryContact, position }) => ({
      ...c, isPrimaryContact, position, fullName: [c.firstName, c.lastName].filter(Boolean).join(' '),
    }));
  }

  /** Both, for the form's Address & Contacts section */
  async addressContacts(ctx: Ctx, kind: PartyKind, partyId: string) {
    return { addresses: await this.addresses(ctx, kind, partyId), contacts: await this.contacts(ctx, kind, partyId) };
  }

  private async address(ctx: Ctx, kind: PartyKind, partyId: string, id: string) {
    const found = (await this.addresses(ctx, kind, partyId)).find((a) => a.id === id);
    if (!found) throw new DomainError(`Address not found on this ${kind}`, 404);
    return found;
  }

  private async contact(ctx: Ctx, kind: PartyKind, partyId: string, id: string) {
    const found = (await this.contacts(ctx, kind, partyId)).find((c) => c.id === id);
    if (!found) throw new DomainError(`Contact not found on this ${kind}`, 404);
    return found;
  }

  private flag(value: unknown, what: string): boolean | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'boolean') throw new DomainError(`${what} is yes or no`, 422);
    return value;
  }

  /** The party's primary mark taken off its other address or contact (another one is becoming primary) */
  private async clearPrimary(ctx: Ctx, kind: PartyKind, partyId: string, parentType: 'address' | 'contact', exceptLinkOf?: string) {
    const own = parentType === 'address' ? dynamicLinks.addressId : dynamicLinks.contactId;
    await ctx.tx.update(dynamicLinks).set({ isPrimary: false })
      .where(and(eq(this.partyCol(kind), partyId), eq(dynamicLinks.parentType, parentType), eq(dynamicLinks.isPrimary, true), exceptLinkOf ? ne(own, exceptLinkOf) : undefined));
  }

  private async hasPrimary(ctx: Ctx, kind: PartyKind, partyId: string, parentType: 'address' | 'contact', except?: string) {
    const own = parentType === 'address' ? dynamicLinks.addressId : dynamicLinks.contactId;
    const [p] = await ctx.tx.select({ id: dynamicLinks.id }).from(dynamicLinks)
      .where(and(eq(this.partyCol(kind), partyId), eq(dynamicLinks.parentType, parentType), eq(dynamicLinks.isPrimary, true), except ? ne(own, except) : undefined)).limit(1);
    return !!p;
  }

  private async setPrimary(ctx: Ctx, kind: PartyKind, partyId: string, parentType: 'address' | 'contact', id: string, primary: boolean) {
    const own = parentType === 'address' ? dynamicLinks.addressId : dynamicLinks.contactId;
    if (primary) await this.clearPrimary(ctx, kind, partyId, parentType, id);
    await ctx.tx.update(dynamicLinks).set({ isPrimary: primary }).where(and(eq(own, id), eq(this.partyCol(kind), partyId)));
  }

  /** A client's form keeps one office and the factories the setting allows: an active address more is refused */
  private async assertClientRoom(ctx: Ctx, kind: PartyKind, partyId: string, type: string, exceptId?: string) {
    if (kind !== 'client') return;
    const active = (await this.addresses(ctx, kind, partyId)).filter((a) => a.status === 1 && a.id !== exceptId);
    const office = (OFFICE_TYPES as readonly string[]).includes(type);
    if (office && active.some((a) => (OFFICE_TYPES as readonly string[]).includes(a.addressType))) {
      throw new DomainError('A client has one office address (Office or Billing): change that one, or disable it first', 422);
    }
    const max = (await this.settings.get<number>(ctx, CLIENT_MAX_FACTORIES)).value ?? MAX_FACTORIES;
    if (!office && active.filter((a) => !(OFFICE_TYPES as readonly string[]).includes(a.addressType)).length >= max) {
      throw new DomainError(`A client has at most ${max} factory and delivery addresses (setting masters.client_max_factories): disable one first`, 422);
    }
  }

  // ------------------------------------------------------------------ addresses

  async addAddress(ctx: Ctx, kind: PartyKind, partyId: string, input: AddressInput) {
    await this.assertParty(ctx, kind, partyId);
    const v = addressValues(input);
    await this.assertClientRoom(ctx, kind, partyId, v.addressType);
    const asked = this.flag(input.isPrimaryAddress, 'Preferred Billing Address');
    const primary = asked ?? !(await this.hasPrimary(ctx, kind, partyId, 'address'));
    const [row] = await ctx.tx.insert(addresses).values({ tenantId: ctx.tenantId, ...v, createdBy: ctx.userId }).returning({ id: addresses.id });
    const [{ next }] = await ctx.tx.select({ next: sql<number>`coalesce(max(${dynamicLinks.position}) + 1, 0)::int` }).from(dynamicLinks)
      .where(and(eq(this.partyCol(kind), partyId), eq(dynamicLinks.parentType, 'address')));
    if (primary) await this.clearPrimary(ctx, kind, partyId, 'address');
    await ctx.tx.insert(dynamicLinks).values({
      tenantId: ctx.tenantId, parentType: 'address', addressId: row.id, linkDoctype: kind, supplierId: kind === 'supplier' ? partyId : null, clientId: kind === 'client' ? partyId : null,
      isPrimary: primary, position: next,
    });
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', reason: optionalText(input.reason, 'Reason'), changes: [{ field: `address (${v.addressType})`, from: null, to: v.addressLine1 }] });
    return this.address(ctx, kind, partyId, row.id);
  }

  async updateAddress(ctx: Ctx, kind: PartyKind, partyId: string, id: string, input: AddressInput) {
    const before = await this.address(ctx, kind, partyId, id);
    const pick = (k: keyof AddressInput) => (input[k] === undefined ? (before as Record<string, unknown>)[k] : input[k]);
    const v = addressValues(Object.fromEntries((['addressTitle', 'addressType', 'addressLine1', 'addressLine2', 'city', 'district', 'state', 'pincode', 'country', 'gstin', 'phone', 'emailId', 'isShippingAddress'] as const).map((k) => [k, pick(k)])));
    const typeOffice = (t: string) => (OFFICE_TYPES as readonly string[]).includes(t);
    if (before.status === 1 && typeOffice(v.addressType) !== typeOffice(before.addressType)) await this.assertClientRoom(ctx, kind, partyId, v.addressType, id);
    const asked = this.flag(input.isPrimaryAddress, 'Preferred Billing Address');
    if (asked && before.status !== 1) throw new DomainError('This address is disabled: enable it before making it the primary one', 422);
    const after = { ...before, ...v, isPrimaryAddress: asked ?? before.isPrimaryAddress };
    const changes = diff(before, after, ['addressTitle', 'addressType', 'addressLine1', 'addressLine2', 'city', 'district', 'state', 'pincode', 'country', 'gstin', 'phone', 'emailId', 'isShippingAddress', 'isPrimaryAddress'])
      .map((c) => ({ ...c, field: `address ${before.addressTitle || before.addressLine1}: ${c.field}` }));
    if (!changes.length) return before;
    await ctx.tx.update(addresses).set({ ...v, updatedAt: new Date() }).where(eq(addresses.id, id));
    if (after.isPrimaryAddress !== before.isPrimaryAddress) await this.setPrimary(ctx, kind, partyId, 'address', id, after.isPrimaryAddress);
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.address(ctx, kind, partyId, id);
  }

  /** Disabled (no longer anyone's primary: the database takes the mark off) or enabled again (primary when the party has none) */
  async setAddressStatus(ctx: Ctx, kind: PartyKind, partyId: string, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.address(ctx, kind, partyId, id);
    if (before.status === to) return before;
    if (to === 1) await this.assertClientRoom(ctx, kind, partyId, before.addressType, id);
    await ctx.tx.update(addresses).set({ status: to, updatedAt: new Date() }).where(eq(addresses.id, id));
    if (to === 1 && !(await this.hasPrimary(ctx, kind, partyId, 'address'))) await this.setPrimary(ctx, kind, partyId, 'address', id, true);
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', changes: [{ field: `address ${before.addressTitle || before.addressLine1}: status`, from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.address(ctx, kind, partyId, id);
  }

  // ------------------------------------------------------------------ contacts

  /** The address a contact sits at: one of the party's own, or none */
  private async addressOf(ctx: Ctx, kind: PartyKind, partyId: string, value: unknown): Promise<string | null> {
    if (value === undefined || value === null || value === '') return null;
    const id = textOf(value);
    if (!UUID.test(id) || !(await this.addresses(ctx, kind, partyId)).some((a) => a.id === id)) throw new DomainError(`That address is not one of this ${kind}'s`, 422);
    return id;
  }

  async addContact(ctx: Ctx, kind: PartyKind, partyId: string, input: ContactInput) {
    await this.assertParty(ctx, kind, partyId);
    const v = contactValues(input);
    const addressId = await this.addressOf(ctx, kind, partyId, input.addressId);
    const asked = this.flag(input.isPrimaryContact, 'Primary Contact');
    const primary = asked ?? !(await this.hasPrimary(ctx, kind, partyId, 'contact'));
    const [row] = await ctx.tx.insert(contacts).values({ tenantId: ctx.tenantId, ...v, addressId, createdBy: ctx.userId }).returning({ id: contacts.id });
    if (primary) await this.clearPrimary(ctx, kind, partyId, 'contact');
    await ctx.tx.insert(dynamicLinks).values({
      tenantId: ctx.tenantId, parentType: 'contact', contactId: row.id, linkDoctype: kind, supplierId: kind === 'supplier' ? partyId : null, clientId: kind === 'client' ? partyId : null, isPrimary: primary,
    });
    const name = [v.firstName, v.lastName].filter(Boolean).join(' ');
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', reason: optionalText(input.reason, 'Reason'), changes: [{ field: `contact: ${name}`, from: null, to: `${v.purposes.join(', ')}${primary ? ' (primary)' : ''}` }] });
    return this.contact(ctx, kind, partyId, row.id);
  }

  async updateContact(ctx: Ctx, kind: PartyKind, partyId: string, id: string, input: ContactInput) {
    const before = await this.contact(ctx, kind, partyId, id);
    const pick = (k: keyof ContactInput) => (input[k] === undefined ? (before as Record<string, unknown>)[k] : input[k]);
    const v = contactValues(Object.fromEntries((['firstName', 'lastName', 'designation', 'emailId', 'phone', 'mobileNo', 'purposes'] as const).map((k) => [k, pick(k)])));
    const addressId = input.addressId === undefined ? before.addressId : await this.addressOf(ctx, kind, partyId, input.addressId);
    const asked = this.flag(input.isPrimaryContact, 'Primary Contact');
    if (asked && before.status !== 1) throw new DomainError(`${before.fullName} is disabled: enable the contact before making it the primary one`, 422);
    const after = { ...before, ...v, addressId, isPrimaryContact: asked ?? before.isPrimaryContact };
    const changes = diff(before, after, ['firstName', 'lastName', 'designation', 'emailId', 'phone', 'mobileNo', 'purposes', 'addressId', 'isPrimaryContact'])
      .map((c) => ({ ...c, field: `contact ${before.fullName}: ${c.field}` }));
    if (!changes.length) return before;
    await ctx.tx.update(contacts).set({ ...v, addressId, updatedAt: new Date() }).where(eq(contacts.id, id));
    if (after.isPrimaryContact !== before.isPrimaryContact) await this.setPrimary(ctx, kind, partyId, 'contact', id, after.isPrimaryContact);
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.contact(ctx, kind, partyId, id);
  }

  async setContactStatus(ctx: Ctx, kind: PartyKind, partyId: string, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.contact(ctx, kind, partyId, id);
    if (before.status === to) return before;
    await ctx.tx.update(contacts).set({ status: to, updatedAt: new Date() }).where(eq(contacts.id, id));
    if (to === 1 && !(await this.hasPrimary(ctx, kind, partyId, 'contact'))) await this.setPrimary(ctx, kind, partyId, 'contact', id, true);
    await this.audit.record(ctx, { docType: DOC[kind], docId: partyId, action: 'update', changes: [{ field: `contact ${before.fullName}: status`, from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.contact(ctx, kind, partyId, id);
  }
}

/** A supplier's active purchase contacts' emails, the primary first (each once, lower case); any module reads it here */
export const purchaseEmailsOf = async (ctx: Ctx, supplierId: string): Promise<string[]> => {
  const rows = await ctx.tx.select({ email: contacts.emailId }).from(dynamicLinks).innerJoin(contacts, eq(contacts.id, dynamicLinks.contactId))
    .where(and(eq(dynamicLinks.supplierId, supplierId), eq(contacts.status, 1), sql`'purchase' = any(${contacts.purposes})`, sql`${contacts.emailId} is not null`))
    .orderBy(desc(dynamicLinks.isPrimary), asc(contacts.firstName));
  return [...new Set(rows.map((r) => (r.email as string).toLowerCase()))];
};

/** A supplier's primary contact's email, or null */
const primaryEmailOf = async (ctx: Ctx, supplierId: string): Promise<string | null> => {
  const [row] = await ctx.tx.select({ email: contacts.emailId }).from(dynamicLinks).innerJoin(contacts, eq(contacts.id, dynamicLinks.contactId))
    .where(and(eq(dynamicLinks.supplierId, supplierId), eq(dynamicLinks.isPrimary, true), eq(contacts.status, 1))).limit(1);
  return row?.email ?? null;
};

/**
 * Where a supplier's RFQ or PO email goes: its active purchase contacts (the first as To, the others copied), else its
 * primary contact's email, else the address given (its own email, the PO's frozen copy: as before the contacts)
 */
export const supplierMailOf = async (ctx: Ctx, supplierId: string, fallback: string | null | undefined): Promise<{ to: string | null; cc: string[] }> => {
  const list = await purchaseEmailsOf(ctx, supplierId);
  if (list.length) return { to: list[0], cc: list.slice(1) };
  return { to: (await primaryEmailOf(ctx, supplierId)) || fallback || null, cc: [] };
};
