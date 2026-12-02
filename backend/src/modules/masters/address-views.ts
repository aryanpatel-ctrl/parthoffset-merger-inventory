import { and, eq, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { addresses, contacts, dynamicLinks } from '../../db/schema';
import type { Address } from './domain/parties';

/**
 * A client's addresses as the order forms, the client form and the data move read them (0217: they were
 * client_addresses; now ERPNext's Address with its Links, and the contact person sitting at it): office (an Office or
 * Billing address) or factory (any other type), in the client's order, each with its contact person. Any module reads
 * them here (no service to inject)
 */
export interface ClientAddressRow extends Address { clientId: string; position: number; status: number; addressType: string; isPrimary: boolean }

type Raw = {
  id: string; client_id: string; kind: string; name: string | null; address: string; country: string; state: string | null; city: string | null; district: string | null;
  pincode: string | null; contact_name: string | null; contact_phone: string | null; contact_email: string | null; position: number; status: number; address_type: string; is_primary: boolean;
};

const shape = (r: Raw): ClientAddressRow => ({
  id: r.id, clientId: r.client_id, kind: r.kind as Address['kind'], name: r.name, address: r.address, country: r.country, state: r.state, city: r.city, district: r.district,
  pincode: r.pincode, contactName: r.contact_name, contactPhone: r.contact_phone, contactEmail: r.contact_email, position: r.position, status: r.status, addressType: r.address_type,
  isPrimary: r.is_primary,
});

const query = (where: ReturnType<typeof sql>) => sql`
  select a.id, l.client_id, case when a.address_type in ('Office', 'Billing') then 'office' else 'factory' end as kind, a.address_title as name,
    concat_ws(', ', a.address_line1, a.address_line2) as address, a.country, a.state, a.city, a.district, a.pincode, a.status, l.position, l.is_primary, a.address_type,
    ct.name as contact_name, ct.phone as contact_phone, ct.email as contact_email
  from ${dynamicLinks} l join ${addresses} a on a.id = l.address_id
  left join lateral (
    select nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') as name, coalesce(c.mobile_no, c.phone) as phone, c.email_id as email
    from ${contacts} c join ${dynamicLinks} cl on cl.contact_id = c.id and cl.client_id = l.client_id
    where c.address_id = a.id and c.status = 1 order by c.created_at, c.id limit 1
  ) ct on true
  where l.parent_type = 'address' and ${where}
  order by l.client_id, l.position, a.created_at, a.id`;

/** Several clients' addresses (active ones only when asked), in each client's order */
export const clientAddressesOf = async (ctx: Ctx, clientIds: string[], { activeOnly = false }: { activeOnly?: boolean } = {}): Promise<ClientAddressRow[]> => {
  const ids = [...new Set(clientIds)];
  if (!ids.length) return [];
  const res = await ctx.tx.execute<Raw>(query(sql`l.client_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})${activeOnly ? sql` and a.status = 1` : sql``}`));
  return res.rows.map(shape);
};

/** One address of a client (any status), or null when it is not that client's */
export const clientAddressOf = async (ctx: Ctx, addressId: string, clientId: string): Promise<ClientAddressRow | null> => {
  const res = await ctx.tx.execute<Raw>(query(sql`a.id = ${addressId}::uuid and l.client_id = ${clientId}::uuid`));
  return res.rows[0] ? shape(res.rows[0]) : null;
};

/** The address type of a client form's kind: the office an Office address, a factory a Plant one (delivered to) */
export const addressTypeOfKind = (kind: Address['kind']): string => (kind === 'office' ? 'Office' : 'Plant');

/**
 * A client's addresses as its form sends them (office, main factory, units: checkAddresses), written to the new tables:
 * one sent with an id is that address changed (it must be one of the client's), one without a new address linked to the
 * client, one left out disabled (an order may still name it: the caller refuses that first). Each address's contact
 * person is the contact sitting at it (made, changed, or disabled when emptied). The office (else the first) is the
 * client's primary address when it has none
 */
export const writeClientAddresses = async (ctx: Ctx, clientId: string, list: Address[], before: ClientAddressRow[]) => {
  const kept = new Set(list.filter((a) => a.id).map((a) => a.id as string));
  for (const gone of before.filter((b) => b.status === 1 && !kept.has(b.id as string))) {
    await ctx.tx.update(addresses).set({ status: 0, updatedAt: new Date() }).where(eq(addresses.id, gone.id as string));
  }
  const hasPrimary = before.some((b) => b.isPrimary && b.status === 1 && kept.has(b.id as string));
  let primaryGiven = hasPrimary;
  for (const [position, a] of list.entries()) {
    const fields = {
      addressTitle: a.name, addressType: addressTypeOfKind(a.kind), addressLine1: a.address, addressLine2: null, country: a.country, state: a.state, city: a.city,
      district: a.district, pincode: a.pincode, isShippingAddress: a.kind === 'factory', status: 1,
    };
    let id = a.id;
    if (id) {
      const was = before.find((b) => b.id === id);
      // The type stays a Billing / Shipping / Warehouse one chosen in Address & Contacts while its kind does not change
      const addressType = was && (was.kind === a.kind) ? was.addressType : fields.addressType;
      await ctx.tx.update(addresses).set({ ...fields, addressType, updatedAt: new Date() }).where(eq(addresses.id, id));
      await ctx.tx.update(dynamicLinks).set({ position }).where(and(eq(dynamicLinks.addressId, id), eq(dynamicLinks.clientId, clientId)));
    } else {
      const [made] = await ctx.tx.insert(addresses).values({ tenantId: ctx.tenantId, ...fields, createdBy: ctx.userId }).returning({ id: addresses.id });
      id = made.id;
      const primary = !primaryGiven && (a.kind === 'office' || !list.some((x) => x.kind === 'office'));
      if (primary) primaryGiven = true;
      await ctx.tx.insert(dynamicLinks).values({ tenantId: ctx.tenantId, parentType: 'address', addressId: id, linkDoctype: 'client', clientId, isPrimary: primary, position });
    }
    // Its contact person
    const person = a.contactName || a.contactEmail || a.contactPhone;
    const [at] = await ctx.tx.select({ id: contacts.id }).from(contacts).innerJoin(dynamicLinks, and(eq(dynamicLinks.contactId, contacts.id), eq(dynamicLinks.clientId, clientId)))
      .where(and(eq(contacts.addressId, id), eq(contacts.status, 1))).orderBy(contacts.createdAt).limit(1);
    if (person && at) {
      await ctx.tx.update(contacts).set({ firstName: person.slice(0, 100), lastName: null, mobileNo: a.contactPhone, emailId: a.contactEmail, updatedAt: new Date() }).where(eq(contacts.id, at.id));
    } else if (person) {
      const [c] = await ctx.tx.insert(contacts).values({
        tenantId: ctx.tenantId, firstName: person.slice(0, 100), mobileNo: a.contactPhone, emailId: a.contactEmail, purposes: [a.kind === 'office' ? 'general' : 'dispatch'], addressId: id, createdBy: ctx.userId,
      }).returning({ id: contacts.id });
      await ctx.tx.insert(dynamicLinks).values({ tenantId: ctx.tenantId, parentType: 'contact', contactId: c.id, linkDoctype: 'client', clientId, position: 100 + position });
    } else if (at) {
      await ctx.tx.update(contacts).set({ status: 0, updatedAt: new Date() }).where(eq(contacts.id, at.id));
    }
  }
};
