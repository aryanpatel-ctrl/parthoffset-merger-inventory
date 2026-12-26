import { Injectable } from '@nestjs/common';
import { likeText } from '../../common/like';
import { and, arrayContains, asc, eq, ilike, ne, or, sql } from 'drizzle-orm';
import { paged, parsePaging } from '../../common/paging';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { isWhatsAppGroupId } from '../../common/whatsapp-group';
import { normaliseGstin, normalisePan, panOf, stateCodeOf } from '../../core/tax/gstin';
import { Ctx } from '../../db/db.service';
import { suppliers } from '../../db/schema';
import { itemTypeOf, purchasedItemTypeOf } from './domain/item-types';
import { rolesOf, SupplierRole } from './domain/production-masters';
import { MasterCodesService } from './master-codes.service';
import { GST_REGISTRATION as REGISTRATION, NEEDS_GSTIN } from './domain/parties';
import { checkEmail, checkPhone } from '../../common/fields';
import { paymentTermsFromText } from '../purchasing/domain/payment-terms';
import { paymentTermsChecked, paymentTermsList } from '../purchasing/terms-views';
import { PriceListsService } from './item-prices.service';

export interface SupplierInput {
  code?: string;
  name?: string;
  mailingName?: string | null;
  gstRegistrationType?: string;
  gstin?: string | null;
  pan?: string | null;
  country?: string;
  state?: string | null;
  city?: string | null;
  pincode?: string | null;
  address?: string | null;
  factoryAddress?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  paymentTerms?: string | null;
  /** Its default Price List (ERPNext Supplier.default_price_list): an enabled buying list's id; null: none */
  defaultPriceListId?: string | null;
  whatsappNumber?: string | null;
  /** WhatsApp Web: the group that takes this supplier's messages (its id, from the top bar's WhatsApp popup) */
  whatsappGroupId?: string | null;
  itemTypes?: string[];
  /** material / tooling (none given on a new supplier: material) */
  roles?: string[];
}

const FIELDS = ['name', 'mailingName', 'gstRegistrationType', 'gstin', 'pan', 'stateCode', 'country', 'state', 'city', 'pincode', 'address', 'factoryAddress',
  'phone', 'email', 'website', 'contactName', 'contactPhone', 'contactEmail', 'paymentTerms', 'defaultPriceListId', 'whatsappNumber', 'whatsappGroupId', 'itemTypes', 'roles'] as const;

const opt = (v: string | null | undefined) => (v === null || v === undefined ? null : v.trim() || null);

/**
 * Suppliers (SAP: business partner as supplier; Dynamics 365: vendors). GST details are checked as a supplier's tax
 * invoices need them: a registered supplier has a valid GSTIN (check character included), the PAN inside it, and
 * its state from it; one active supplier per GSTIN. Its roles say what it is asked for: material and / or tooling
 * (the vendors of the process steps' plates, dies and blocks; owner decision 2026-10-30: no separate Vendor master).
 */
@Injectable()
export class SuppliersService {
  constructor(
    private readonly codes: MasterCodesService,
    private readonly audit: AuditService,
    private readonly priceLists: PriceListsService,
  ) {}

  /**
   * A supplier's values, checked. On an edit (changed given) a phone, email or PIN code is checked only when the edit
   * changes it: an imported one the old app took (two numbers in one field…) doesn't block another change (2026-12-25:
   * paper added to the paper suppliers' item types was refused for their old phone numbers)
   */
  private values(input: SupplierInput, changed?: (field: keyof SupplierInput) => boolean) {
    const check = (field: keyof SupplierInput) => !changed || changed(field);
    const name = input.name?.trim();
    if (!name) throw new DomainError('A supplier needs a name', 422);
    const registration = (input.gstRegistrationType || 'registered') as (typeof REGISTRATION)[number];
    if (!REGISTRATION.includes(registration)) throw new DomainError(`GST registration type is one of: ${REGISTRATION.join(', ')}`, 422);
    let gstin = opt(input.gstin);
    if (NEEDS_GSTIN.includes(registration)) {
      if (!gstin) throw new DomainError(`A ${registration} supplier needs its GSTIN`, 422);
      gstin = normaliseGstin(gstin);
    } else if (gstin) {
      throw new DomainError(`An ${registration} supplier has no GSTIN: remove it or change the registration type`, 422);
    }
    let pan = opt(input.pan) ? normalisePan(input.pan as string) : null;
    if (gstin) {
      if (pan && pan !== panOf(gstin)) throw new DomainError(`The PAN ${pan} is not the one in GSTIN ${gstin} (${panOf(gstin)})`, 422);
      pan = panOf(gstin);
    }
    // The same email and phone rules as clients (common/fields)
    for (const [field, key] of [['email', 'email'], ['contact email', 'contactEmail']] as const) if (check(key)) checkEmail(opt(input[key]), field);
    for (const [field, key] of [['phone', 'phone'], ['contact phone', 'contactPhone'], ['WhatsApp number', 'whatsappNumber']] as const) if (check(key)) checkPhone(opt(input[key]), field);
    // A WhatsApp group's id: digits (and a dash for an old group), then the group suffix
    const groupId = opt(input.whatsappGroupId);
    if (check('whatsappGroupId') && groupId && !isWhatsAppGroupId(groupId)) throw new DomainError(`Not a WhatsApp group id: ${groupId} (choose it from the WhatsApp Group list)`, 422);
    const pincode = opt(input.pincode);
    if (check('pincode') && pincode && (input.country ?? 'India') === 'India' && !/^[1-9][0-9]{5}$/.test(pincode)) throw new DomainError(`Not a valid PIN code: ${pincode}`, 422);
    const itemTypes = [...new Set((input.itemTypes ?? []).map((t) => purchasedItemTypeOf(t)))];
    return {
      name, mailingName: opt(input.mailingName), gstRegistrationType: registration, gstin, pan, stateCode: gstin ? stateCodeOf(gstin) : null,
      country: input.country?.trim() || 'India', state: opt(input.state), city: opt(input.city), pincode, address: opt(input.address),
      factoryAddress: opt(input.factoryAddress), phone: opt(input.phone), email: opt(input.email)?.toLowerCase() ?? null, website: opt(input.website),
      contactName: opt(input.contactName), contactPhone: opt(input.contactPhone), contactEmail: opt(input.contactEmail)?.toLowerCase() ?? null,
      paymentTerms: opt(input.paymentTerms), whatsappNumber: opt(input.whatsappNumber), whatsappGroupId: groupId, itemTypes, roles: rolesOf(input.roles),
    };
  }

  private async assertGstinFree(ctx: Ctx, gstin: string | null, exceptId?: string) {
    if (!gstin) return;
    const [other] = await ctx.tx.select({ code: suppliers.code, name: suppliers.name }).from(suppliers)
      .where(and(eq(suppliers.gstin, gstin), eq(suppliers.status, 1), exceptId ? ne(suppliers.id, exceptId) : undefined)).limit(1);
    if (other) throw new DomainError(`GSTIN ${gstin} is already supplier ${other.code} (${other.name}): edit that one instead`, 409);
  }

  private async taken(ctx: Ctx, code: string): Promise<boolean> {
    return (await ctx.tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.code, code)).limit(1)).length > 0;
  }

  /** The code a new supplier would get now (for the form; saving may give another if someone saves first) */
  nextCode(ctx: Ctx) {
    return this.codes.peek(ctx, 'supplier', (c) => this.taken(ctx, c));
  }

  /**
   * Its payment terms as one of Master › Reasons › Payment terms: a code, its words, or the way they were typed before
   * the list ("Net 30", "30 days" → net_30); other text is refused. The terms it already has stay (an older one's text)
   */
  private async termsOf(ctx: Ctx, value: string | null, kept?: string | null): Promise<string | null> {
    if (!value) return null;
    if (kept && value === kept) return kept;
    return paymentTermsChecked(ctx, paymentTermsFromText(value, await paymentTermsList(ctx)) ?? value, kept);
  }

  async create(ctx: Ctx, input: SupplierInput) {
    const v = { ...this.values(input), defaultPriceListId: await this.priceLists.assertDefault(ctx, input.defaultPriceListId ?? null, 'buying') };
    v.paymentTerms = await this.termsOf(ctx, v.paymentTerms);
    await this.assertGstinFree(ctx, v.gstin);
    let code: string;
    if (input.code) {
      code = input.code.trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9/_-]{0,29}$/.test(code)) throw new DomainError(`Supplier code: capital letters, digits, / _ or -, up to 30 characters ("${code}")`, 422);
      if (await this.taken(ctx, code)) throw new DomainError(`Supplier code ${code} is already used`, 409);
    } else {
      code = await this.codes.next(ctx, 'supplier', (c) => this.taken(ctx, c));
    }
    const [row] = await ctx.tx.insert(suppliers).values({ tenantId: ctx.tenantId, code, ...v, createdBy: ctx.userId }).returning({ id: suppliers.id });
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: row.id, action: 'create', changes: [{ field: 'code', from: null, to: code }, { field: 'name', from: null, to: v.name }] });
    return this.get(ctx, row.id);
  }

  async update(ctx: Ctx, id: string, input: SupplierInput) {
    const before = await this.get(ctx, id);
    if (input.code && input.code.trim().toUpperCase() !== before.code) throw new DomainError('A supplier\'s code can\'t change', 422);
    const v = {
      ...this.values({ ...before, ...input } as SupplierInput, (field) => input[field] !== undefined && input[field] !== (before as unknown as SupplierInput)[field]),
      defaultPriceListId: input.defaultPriceListId === undefined ? before.defaultPriceListId : await this.priceLists.assertDefault(ctx, input.defaultPriceListId, 'buying', before.defaultPriceListId),
    };
    v.paymentTerms = await this.termsOf(ctx, v.paymentTerms, before.paymentTerms);
    await this.assertGstinFree(ctx, v.gstin, id);
    const changes = diff(before as unknown as Record<string, unknown>, v as unknown as Record<string, unknown>, [...FIELDS]);
    if (!changes.length) return before;
    await ctx.tx.update(suppliers).set({ ...v, updatedAt: new Date() }).where(eq(suppliers.id, id));
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: id, action: 'update', changes });
    return this.get(ctx, id);
  }

  /** One role more, nothing else of the supplier read or checked (an old record may not pass today's form) */
  async addRole(ctx: Ctx, id: string, role: SupplierRole) {
    const before = await this.get(ctx, id);
    if (before.roles.includes(role)) return before;
    await ctx.tx.update(suppliers).set({ roles: [...before.roles, role], updatedAt: new Date() }).where(eq(suppliers.id, id));
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: id, action: 'update', changes: [{ field: 'roles', from: before.roles, to: [...before.roles, role] }] });
    return this.get(ctx, id);
  }

  /** The supplier agreed (or no longer agrees) to get POs and reminders on WhatsApp */
  async setWhatsappConsent(ctx: Ctx, id: string, given: boolean) {
    const before = await this.get(ctx, id);
    if (given && !before.whatsappNumber && !before.whatsappGroupId) throw new DomainError('Add the supplier\'s WhatsApp number or group first', 422);
    const consent = { given, at: new Date().toISOString(), by: ctx.userId };
    await ctx.tx.update(suppliers).set({ whatsappConsent: consent, updatedAt: new Date() }).where(eq(suppliers.id, id));
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: id, action: 'update', changes: [{ field: 'whatsappConsent', from: before.whatsappConsent?.given ?? false, to: given }] });
    return this.get(ctx, id);
  }

  async setStatus(ctx: Ctx, id: string, status: number, reason?: string) {
    if (status !== 0 && status !== 1) throw new DomainError('Status is 1 (active) or 0 (inactive)', 422);
    const before = await this.get(ctx, id);
    if (before.status === status) return before;
    if (status === 1) await this.assertGstinFree(ctx, before.gstin, id);
    await ctx.tx.update(suppliers).set({ status, updatedAt: new Date() }).where(eq(suppliers.id, id));
    await this.audit.record(ctx, { docType: 'SUPPLIER', docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to: status }], reason: reason ?? null });
    return this.get(ctx, id);
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await ctx.tx.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
    if (!row) throw new DomainError('Supplier not found', 404);
    const { tenantId: _t, createdBy: _c, ...rest } = row;
    return { ...rest, roles: row.roles as SupplierRole[], whatsappConsent: row.whatsappConsent as { given: boolean; at: string; by: string | null } | null };
  }

  /**
   * A vendor for a process step: an active supplier with the tooling role (its email: its own, else its contact's).
   * Refused, saying why, for anything else
   */
  async vendor(ctx: Ctx, id: string) {
    const s = await this.get(ctx, id);
    if (s.status !== 1) throw new DomainError(`Supplier ${s.code} (${s.name}) is inactive`, 422);
    if (!s.roles.includes('tooling')) throw new DomainError(`${s.name} is not a tooling vendor: give the supplier the tooling role first`, 422);
    return { id: s.id, code: s.code, name: s.name, email: s.email ?? s.contactEmail };
  }

  async list(ctx: Ctx, query: { q?: string; itemType?: string; role?: string; status?: string; page?: string; limit?: string }) {
    const paging = parsePaging(query);
    const q = query.q?.trim();
    const where = and(
      query.status === 'all' ? undefined : eq(suppliers.status, query.status === '0' ? 0 : 1),
      query.itemType ? arrayContains(suppliers.itemTypes, [itemTypeOf(query.itemType)]) : undefined,
      query.role ? arrayContains(suppliers.roles, rolesOf([query.role])) : undefined,
      q ? or(ilike(suppliers.code, likeText(q)), ilike(suppliers.name, likeText(q)), ilike(suppliers.gstin, likeText(q))) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      ctx.tx.select({ id: suppliers.id, code: suppliers.code, name: suppliers.name, gstin: suppliers.gstin, city: suppliers.city, itemTypes: suppliers.itemTypes, roles: suppliers.roles, status: suppliers.status })
        .from(suppliers).where(where).orderBy(asc(suppliers.name)).limit(paging.limit).offset(paging.offset),
      ctx.tx.select({ total: sql<number>`count(*)::int` }).from(suppliers).where(where),
    ]);
    return paged(rows, total, paging);
  }
}

