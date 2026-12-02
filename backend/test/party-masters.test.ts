/**
 * The parties' own masters as ERPNext keeps them (report 2026-12-01 items 12 and 13; owner 2026-12-01):
 *   Payment Term and Payment Terms Template: every company starts with the list the code had, one term and one template
 *   of one 100% row each (a new company too, by the database); a template's portions add up to 100% (the service and a
 *   deferred check in the database); suppliers, clients, RFQs and POs link a template (the database refuses anything
 *   else; a supplier's and a document's code follow it); a disabled one is not chosen anew (what has it keeps it); the
 *   template new RFQs and POs start with can't be disabled; documents show the name and the schedule in words.
 *   Address and Contact with their links: one primary address and one primary contact per party, an active one; the
 *   party's single fields follow the rows and the rows the fields (the old forms, the data move); a client's addresses
 *   are Addresses now (the order forms read them); RFQs and POs are emailed to the supplier's purchase contacts (the
 *   first as To, the others copied), else its primary contact's email, else its own.
 */
import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { AccessService } from '../src/core/authz/access.service';
import { EventDispatcher } from '../src/core/events/event-dispatcher';
import { Ctx, DbService } from '../src/db/db.service';
import { InMemoryMailTransport, MAIL_TRANSPORT } from '../src/integration/mail/mail-transport';
import { paymentTermRightsOf } from '../src/data-move/rights';
import { AddressContactsService } from '../src/modules/masters/address-contacts.service';
import { ClientsService } from '../src/modules/masters/clients.service';
import { PaymentTermsService } from '../src/modules/masters/payment-terms.service';
import { ReasonsService } from '../src/modules/masters/reasons.service';
import { SuppliersService } from '../src/modules/masters/suppliers.service';
import { STARTING_PAYMENT_TERMS } from '../src/modules/purchasing/domain/payment-terms';
import { PoService } from '../src/modules/purchasing/po.service';
import { paymentTermsChecked, paymentTermsLabelOf } from '../src/modules/purchasing/terms-views';
import { buyingSetup, refusal, registerTestJob } from './fixtures/purchasing';
import { addTemplate } from './fixtures/payment-terms';
import { startApp } from './helpers';

let app: INestApplication;
let http: Awaited<ReturnType<typeof startApp>>['http'];
let owner: Pool;
let s: Awaited<ReturnType<typeof buyingSetup>>;
let mail: InMemoryMailTransport;

const terms = () => app.get(PaymentTermsService);
const book = () => app.get(AddressContactsService);
const sups = () => app.get(SuppliersService);
const inT = <T>(work: (ctx: Ctx) => Promise<T>) => s.inT(work);
const templateId = async (code: string) => ((await inT((ctx) => terms().listTemplates(ctx))).find((t) => t.code === code) as { id: string }).id;
const termId = async (name: string) => ((await inT((ctx) => terms().listTerms(ctx))).find((t) => t.paymentTermName === name) as { id: string }).id;
/** What the database says, as the owner (the error's text, or null) */
const dbSays = async (q: string, params: unknown[]) => { try { await owner.query(q, params); return null; } catch (e) { return (e as Error).message; } };
const supplierRow = async (id: string) => (await owner.query(`select contact_name, contact_phone, contact_email, address, factory_address, payment_terms, payment_terms_template_id from suppliers where id = $1`, [id])).rows[0];
const client = (name: string, extra: object = {}) => inT((ctx) => app.get(ClientsService).create(ctx, { name, gstRegistrationType: 'overseas', ...extra }));

/** A user with these rights at Ahmedabad, signed in */
const userWith = async (name: string, permissions: string[]) => {
  const [{ id: roleId }] = (await owner.query(`insert into roles (tenant_id, name, permissions) values ($1, $2, $3) returning id`, [s.t.tenantId, `${name} role`, permissions])).rows;
  const [{ id }] = (await owner.query(`insert into users (tenant_id, user_name, name, password_hash) values ($1, $2, $2, $3) returning id`, [s.t.tenantId, name, await bcrypt.hash('pw', 4)])).rows;
  await app.get(DbService).inContext({ tenantId: s.t.tenantId }, (ctx) => app.get(AccessService).assignRole(ctx, { userId: id, roleId, plantId: s.t.ahd }));
  return (await http().post('/admin/auth/login').send({ userName: name, password: 'pw' })).body.accessToken as string;
};
const api = (token: string) => ({
  get: (path: string) => http().get(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`),
  post: (path: string, body: object = {}) => http().post(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
  put: (path: string, body: object = {}) => http().put(`/compat/admin${path}`).set('Authorization', `Bearer ${token}`).send(body),
});

beforeAll(async () => {
  ({ app, http } = await startApp({ DEFAULT_TENANT_CODE: 'acme', PUBLIC_APP_URL: 'https://erp.example.test', MAIL_TRANSPORT: 'memory' }));
  owner = new Pool({ connectionString: inject('ownerUrl') });
  registerTestJob(app);
  mail = app.get(MAIL_TRANSPORT);
});
afterAll(async () => { await app.close(); await owner.end(); });
beforeEach(async () => {
  s = await buyingSetup(app, owner, http);
  mail.clear();
});

describe('Payment Term and Payment Terms Template', () => {
  test('every company starts with the list the code had: a term and a template of one 100% row each; a new company too', async () => {
    const list = await inT((ctx) => terms().listTemplates(ctx));
    expect(list.map((t) => [t.code, t.templateName, t.status, t.terms.map((r) => [r.paymentTerm, r.invoicePortion, r.dueDateBasedOn, r.creditDays])])).toEqual(
      STARTING_PAYMENT_TERMS.map((t) => [t.code, t.name, 1, [[t.name, 100, 'Day(s) after invoice date', t.creditDays]]]));
    expect(list.find((t) => t.code === 'net_30')?.words).toBe('Net 30 days (100% 30 days after invoice date)');
    expect(list.find((t) => t.code === 'advance')?.words).toBe('Advance (100% on the invoice date)');
    expect((await inT((ctx) => terms().listTerms(ctx))).map((t) => t.paymentTermName)).toEqual(STARTING_PAYMENT_TERMS.map((t) => t.name));
    // The migration's starting list is the code's
    const sqlList = (await owner.query(`select code, name, credit_days from starting_payment_terms() order by ord`)).rows;
    expect(sqlList.map((r) => [r.code, r.name, r.credit_days])).toEqual(STARTING_PAYMENT_TERMS.map((t) => [t.code, t.name, t.creditDays]));
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('beta', 'Beta') returning id`)).rows;
    const counts = (await owner.query(`select (select count(*)::int from payment_terms_templates where tenant_id = $1) as t, (select count(*)::int from payment_terms where tenant_id = $1) as p,
      (select count(*)::int from payment_terms_template_details where tenant_id = $1) as d`, [other])).rows[0];
    expect(counts).toEqual({ t: STARTING_PAYMENT_TERMS.length, p: STARTING_PAYMENT_TERMS.length, d: STARTING_PAYMENT_TERMS.length });
    // The Reasons kind is gone
    expect(await refusal(inT((ctx) => app.get(ReasonsService).create(ctx, { kind: 'payment_term', code: 'NET_5', label: 'Net 5' })))).toMatch(/^A reason is for one of: .* \(not payment_term\)$/);
  });

  test('a template\'s Invoice Portions add up to 100%: the service and the database', async () => {
    const net30 = await termId('Net 30 days');
    const advance = await termId('Advance');
    expect(await refusal(inT((ctx) => terms().createTemplate(ctx, { templateName: 'Half now', terms: [{ paymentTermId: advance, invoicePortion: 50 }, { paymentTermId: net30, invoicePortion: 40 }] }))))
      .toBe('The Invoice Portions add up to 90%, not 100%');
    expect(await refusal(inT((ctx) => terms().createTemplate(ctx, { templateName: 'Nothing', terms: [] })))).toBe('A Payment Terms Template needs at least one row in its Payment Terms');
    const half = await inT((ctx) => terms().createTemplate(ctx, { templateName: 'Half now, half in 30', terms: [{ paymentTermId: advance, invoicePortion: 50 }, { paymentTermId: net30, invoicePortion: 50 }] }));
    expect([half.code, half.scheduleWords, half.terms.map((r) => r.lineNo)]).toEqual(['half_now_half_in_30', '50% on the invoice date, 50% 30 days after invoice date', [1, 2]]);
    // Month-end terms in ERPNext's words
    const monthEnd = await inT((ctx) => terms().createTerm(ctx, { paymentTermName: '1 month after month end', dueDateBasedOn: 'Month(s) after the end of the invoice month', creditMonths: 1 }));
    expect(monthEnd.dueWords).toBe('100% 1 month after the end of the invoice month');
    // The database: a row more makes 150%; a template with no row
    expect(await dbSays(`insert into payment_terms_template_details (tenant_id, template_id, payment_term_id, invoice_portion) values ($1, $2, $3, 50)`, [s.t.tenantId, half.id, net30]))
      .toBe('Payment Terms Template "Half now, half in 30": the invoice portions add up to 150%, not 100%');
    expect(await dbSays(`insert into payment_terms_templates (tenant_id, code, template_name) values ($1, 'empty', 'Empty')`, [s.t.tenantId]))
      .toBe('Payment Terms Template "Empty" needs at least one row in its Payment Terms');
    expect(await dbSays(`insert into payment_terms (tenant_id, payment_term_name, due_date_based_on) values ($1, 'Odd', 'Day(s) after delivery')`, [s.t.tenantId])).toContain('payment_terms_due_date_based_on');
  });

  test('the database links them: a supplier\'s, a client\'s and a document\'s template; a supplier\'s code follows its template', async () => {
    expect(await dbSays(`update suppliers set payment_terms = 'net_31' where id = $1`, [s.t.local])).toBe('suppliers.payment_terms: "net_31" is not the code of a Payment Terms Template of this company');
    await owner.query(`update suppliers set payment_terms = 'net_45' where id = $1`, [s.t.local]);
    expect((await supplierRow(s.t.local)).payment_terms_template_id).toBe(await templateId('net_45'));
    await owner.query(`update suppliers set payment_terms_template_id = $1 where id = $2`, [await templateId('net_60'), s.t.local]);
    expect((await supplierRow(s.t.local)).payment_terms).toBe('net_60');
    const c = await client('Bright Pharma', { paymentTermsTemplateId: 'net_60' });
    expect(c.paymentTermsTemplateId).toBe(await templateId('net_60'));
    expect(await dbSays(`update clients set payment_terms_template_id = gen_random_uuid() where id = $1`, [c.id])).toContain('clients_payment_terms_template_fk');
    // Another company's template is not this one's
    const [{ id: other }] = (await owner.query(`insert into tenants (code, name) values ('gamma', 'Gamma') returning id`)).rows;
    const [{ id: theirs }] = (await owner.query(`select id from payment_terms_templates where tenant_id = $1 and code = 'net_30'`, [other])).rows;
    expect(await dbSays(`update clients set payment_terms_template_id = $1 where id = $2`, [theirs, c.id])).toContain('clients_payment_terms_template_fk');
  });

  test('a disabled template is not chosen anew; what has it keeps it; the starting template of new RFQs and POs stays active', async () => {
    const net45 = await templateId('net_45');
    await inT((ctx) => terms().setTemplateStatus(ctx, net45, 0, 'Not offered any more'));
    expect(await refusal(inT((ctx) => paymentTermsChecked(ctx, 'net_45')))).toBe('Payment Terms Template "Net 45 days" is disabled: choose an active one');
    expect(await inT((ctx) => paymentTermsChecked(ctx, 'net_45', 'net_45'))).toBe('net_45');
    expect(await refusal(inT((ctx) => sups().create(ctx, { name: 'Late Payer', gstRegistrationType: 'unregistered', paymentTerms: 'net_45' })))).toMatch(/"Net 45 days" is disabled/);
    await owner.query(`update suppliers set payment_terms = 'net_45' where id = $1`, [s.t.local]);
    expect((await inT((ctx) => sups().update(ctx, s.t.local, { city: 'Surat' }))).paymentTerms).toBe('net_45');
    expect(await refusal(client('Slow Pay Ltd', { paymentTermsTemplateId: net45 }))).toBe('Payment Terms Template "Net 45 days" is disabled: choose an active one');
    expect(await refusal(inT(async (ctx) => terms().setTemplateStatus(ctx, await templateId('net_30'), 0))))
      .toBe('Net 30 days is the Payment Terms Template new RFQs and POs start with (System Settings › Purchasing): choose another there first');
    expect((await inT((ctx) => terms().templateOptions(ctx))).map((o) => o.code)).not.toContain('net_45');
    // A disabled Payment Term is not put on a new template
    const term = await termId('Net 45 days');
    await inT((ctx) => terms().setTermStatus(ctx, term, 0));
    expect(await refusal(inT((ctx) => terms().createTemplate(ctx, { templateName: 'Again 45', terms: [{ paymentTermId: term }] })))).toBe('Row 1: Payment Term Net 45 days is disabled');
  });

  test('documents show the template\'s name and schedule; its code stays; names once; the forms\' list carries the words', async () => {
    const own = await inT((ctx) => addTemplate(app, ctx, 'supplier_credit', 'Supplier credit', 45));
    expect(await inT((ctx) => paymentTermsLabelOf(ctx, 'supplier_credit'))).toBe('Supplier credit (100% 45 days after invoice date)');
    expect(await inT((ctx) => paymentTermsLabelOf(ctx, 'net_30'))).toBe('Net 30 days (100% 30 days after invoice date)');
    expect(await inT((ctx) => paymentTermsLabelOf(ctx, 'as_agreed'))).toBe('as_agreed');
    const net30 = await termId('Net 30 days');
    expect(await refusal(inT((ctx) => terms().createTemplate(ctx, { code: 'other_code', templateName: 'supplier CREDIT ', terms: [{ paymentTermId: net30 }] }))))
      .toBe('Payment Terms Template Supplier credit (supplier_credit) already exists');
    expect(await refusal(inT((ctx) => terms().updateTemplate(ctx, own.id, { code: 'other' })))).toBe('The code stays supplier_credit: documents and suppliers keep it. For another, add a new template');
    const renamed = await inT((ctx) => terms().updateTemplate(ctx, own.id, { templateName: 'Mill credit', reason: 'Agreed with the mills' }));
    expect([renamed.code, renamed.words]).toEqual(['supplier_credit', 'Mill credit (100% 45 days after invoice date)']);
    const enums = await http().get('/compat/admin/inventory/settings/enums').set('Authorization', `Bearer ${s.t.users.nita.token}`);
    expect(enums.body.data.paymentTerms.find((t: { value: string }) => t.value === 'supplier_credit')).toEqual({ value: 'supplier_credit', label: 'Mill credit', scheduleWords: '100% 45 days after invoice date', active: true });
  });

  test('their own rights; the data move gives them with the supplier master\'s', async () => {
    const viewer = api(await userWith('viewer', ['paymentTerm_read', 'paymentTermsTemplate_read']));
    expect((await viewer.get('/inventory/payment-terms')).status).toBe(200);
    expect((await viewer.get('/inventory/payment-terms-templates')).status).toBe(200);
    expect((await viewer.post('/inventory/payment-terms', { paymentTermName: 'Net 5 days', creditDays: 5 })).status).toBe(403);
    const keeper = api(await userWith('keeper', ['paymentTerm_read', 'paymentTerm_create', 'paymentTermsTemplate_read', 'paymentTermsTemplate_create', 'paymentTermsTemplate_update']));
    const term = await keeper.post('/inventory/payment-terms', { paymentTermName: 'Net 5 days', creditDays: 5 });
    expect(term.status).toBe(201);
    const made = await keeper.post('/inventory/payment-terms-templates', { templateName: 'Net 5 days', terms: [{ paymentTermId: term.body.data._id, invoicePortion: 100 }] });
    expect([made.status, made.body.data.code, made.body.data.scheduleWords]).toEqual([201, 'net_5_days', '100% 5 days after invoice date']);
    const one = await keeper.get(`/inventory/payment-terms-templates/${made.body.data._id}`);
    expect(one.body.data.history.map((h: { action: string }) => h.action)).toEqual(['create']);
    const nobody = api(await userWith('nobody', ['item_read']));
    expect((await nobody.get('/inventory/payment-terms-templates')).status).toBe(403);
    // The forms' Payment Terms box is every form's (as settings/enums); the Payment Term options are the masters' own
    expect((await nobody.get('/inventory/payment-terms-templates/options')).status).toBe(200);
    expect((await nobody.get('/inventory/payment-terms/options')).status).toBe(403);
    expect((await viewer.get('/inventory/payment-terms/options')).body.data.terms.map((t: { paymentTermName: string }) => t.paymentTermName)).toContain('Net 5 days');
    expect(paymentTermRightsOf(['supplier_read', 'supplier_update', 'item_create'])).toEqual(['paymentTerm_read', 'paymentTerm_update', 'paymentTermsTemplate_read', 'paymentTermsTemplate_update']);
  });
});

describe('Address and Contact', () => {
  test('a supplier\'s single contact and address fields become Contact and Address rows, and follow them both ways', async () => {
    const made = await inT((ctx) => sups().create(ctx, {
      name: 'Kraft Mills', gstRegistrationType: 'unregistered', contactName: 'Ramesh', contactPhone: '9820012345', contactEmail: 'patelaryan2707+ramesh@gmail.com',
      address: '4 Mill Road', factoryAddress: 'Plot 9, GIDC Vapi', city: 'Vapi', pincode: '396195',
    }));
    const both = await inT((ctx) => book().addressContacts(ctx, 'supplier', made.id));
    expect(both.contacts.map((c) => [c.fullName, c.mobileNo, c.emailId, c.purposes, c.isPrimaryContact, c.status])).toEqual([['Ramesh', '9820012345', 'patelaryan2707+ramesh@gmail.com', ['general'], true, 1]]);
    expect(both.addresses.map((a) => [a.addressType, a.addressLine1, a.city, a.pincode, a.isPrimaryAddress])).toEqual([['Office', '4 Mill Road', 'Vapi', '396195', true], ['Plant', 'Plot 9, GIDC Vapi', null, null, false]]);
    // The old form changes its fields: the rows follow
    await inT((ctx) => sups().update(ctx, made.id, { contactName: 'Ramesh Shah', address: '5 Mill Road' }));
    const after = await inT((ctx) => book().addressContacts(ctx, 'supplier', made.id));
    expect([after.contacts[0].fullName, after.addresses.find((a) => a.addressType === 'Office')?.addressLine1]).toEqual(['Ramesh Shah', '5 Mill Road']);
    // A row changes: the fields follow
    const office = after.addresses.find((a) => a.addressType === 'Office') as { id: string };
    const plant = after.addresses.find((a) => a.addressType === 'Plant') as { id: string };
    await inT((ctx) => book().updateAddress(ctx, 'supplier', made.id, office.id, { addressLine1: '6 Mill Road', addressLine2: 'Near the station' }));
    await inT((ctx) => book().setAddressStatus(ctx, 'supplier', made.id, plant.id, 0, 'Closed'));
    expect(await supplierRow(made.id)).toMatchObject({ address: '6 Mill Road, Near the station', factory_address: null, contact_name: 'Ramesh Shah' });
    const history = (await owner.query(`select changes::text as c from change_log where doc_id = $1 order by seq`, [made.id])).rows.map((r) => r.c).join(' ');
    expect(history).toContain('address 5 Mill Road: addressLine1');
  });

  test('one primary contact and address per party, an active one; a new primary takes over; one contact may serve two parties', async () => {
    const first = await inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Anil', lastName: 'Shah', emailId: 'patelaryan2707+anil@gmail.com', purposes: ['purchase'] }));
    expect(first.isPrimaryContact).toBe(true);
    expect(await supplierRow(s.t.local)).toMatchObject({ contact_name: 'Anil Shah', contact_email: 'patelaryan2707+anil@gmail.com' });
    const second = await inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Bina', mobileNo: '98250 11111', purposes: ['accounts'], isPrimaryContact: true }));
    expect((await inT((ctx) => book().contacts(ctx, 'supplier', s.t.local))).map((c) => [c.fullName, c.isPrimaryContact])).toEqual([['Bina', true], ['Anil Shah', false]]);
    expect(await supplierRow(s.t.local)).toMatchObject({ contact_name: 'Bina', contact_phone: '98250 11111', contact_email: null });
    // The database: one primary per party, an active one; a link to a supplier or a client, of an address or a contact
    expect(await dbSays(`update dynamic_links set is_primary = true where contact_id = $1`, [first.id])).toContain('dynamic_links_one_primary');
    await inT((ctx) => book().setContactStatus(ctx, 'supplier', s.t.local, first.id, 0));
    expect(await dbSays(`update dynamic_links set is_primary = false where contact_id = $1`, [second.id])).toBeNull();
    expect(await dbSays(`update dynamic_links set is_primary = true where contact_id = $1`, [first.id])).toBe('An inactive contact can\'t be a party\'s primary one: make it active first');
    expect(await dbSays(`insert into dynamic_links (tenant_id, parent_type, contact_id, link_doctype, supplier_id, client_id) values ($1, 'contact', $2, 'supplier', $3, $4)`,
      [s.t.tenantId, second.id, s.t.local, (await client('Any Client')).id])).toContain('dynamic_links_link');
    expect(await dbSays(`insert into contacts (tenant_id, first_name, purposes) values ($1, 'Sales', '{sales}')`, [s.t.tenantId])).toContain('contacts_purposes');
    expect(await refusal(inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Chetan', purposes: ['sales'] })))).toBe('A contact is for: purchase, accounts, dispatch, quality, general (not sales)');
    // The same person for another supplier (ERPNext: a contact linked to two parties); twice to one refused
    expect(await dbSays(`insert into dynamic_links (tenant_id, parent_type, contact_id, link_doctype, supplier_id) values ($1, 'contact', $2, 'supplier', $3)`, [s.t.tenantId, second.id, s.t.mumbai])).toBeNull();
    expect(await dbSays(`insert into dynamic_links (tenant_id, parent_type, contact_id, link_doctype, supplier_id) values ($1, 'contact', $2, 'supplier', $3)`, [s.t.tenantId, second.id, s.t.mumbai])).toContain('dynamic_links_once');
    // Made inactive: no longer primary (the fields empty); can't be made primary while inactive; enabled, primary again
    await inT((ctx) => book().setContactStatus(ctx, 'supplier', s.t.local, second.id, 0, 'Left the company'));
    expect(await supplierRow(s.t.local)).toMatchObject({ contact_name: null, contact_phone: null });
    expect(await refusal(inT((ctx) => book().updateContact(ctx, 'supplier', s.t.local, second.id, { isPrimaryContact: true })))).toBe('Bina is disabled: enable the contact before making it the primary one');
    await inT((ctx) => book().setContactStatus(ctx, 'supplier', s.t.local, first.id, 1));
    expect(await supplierRow(s.t.local)).toMatchObject({ contact_name: 'Anil Shah' });
  });

  test('a client\'s addresses are Addresses: its form writes them, the order forms read them; Address & Contacts keeps one office', async () => {
    const c = await client('Bright Pharma', {
      contactName: 'Dr Mehta', contactEmail: 'hetnpatel2004+mehta@gmail.com',
      addresses: [
        { kind: 'office', address: 'Corporate Park', country: 'Germany', contactName: 'Front desk' },
        { kind: 'factory', name: 'Unit 2', address: 'Plot 7', country: 'Germany', contactName: 'Store keeper', contactPhone: '9820011111' },
      ],
    });
    expect(c.addresses.map((a) => [a.kind, a.name, a.address, a.contactName, a.contactPhone])).toEqual([['office', null, 'Corporate Park', 'Front desk', null], ['factory', 'Unit 2', 'Plot 7', 'Store keeper', '9820011111']]);
    const both = await inT((ctx) => book().addressContacts(ctx, 'client', c.id));
    expect(both.addresses.map((a) => [a.addressType, a.isPrimaryAddress, a.isShippingAddress])).toEqual([['Office', true, false], ['Plant', false, true]]);
    expect(both.contacts.map((c2) => [c2.fullName, c2.isPrimaryContact, c2.purposes, !!c2.addressId])).toEqual([['Dr Mehta', true, ['general'], false], ['Front desk', false, ['general'], true], ['Store keeper', false, ['dispatch'], true]]);
    // The form takes a factory off: disabled (an order may name it), no longer on the form
    const kept = c.addresses[0];
    const changed = await inT((ctx) => app.get(ClientsService).update(ctx, c.id, { addresses: [kept] }));
    expect(changed.addresses.map((a) => a.address)).toEqual(['Corporate Park']);
    expect((await owner.query(`select status from addresses where address_line1 = 'Plot 7'`)).rows[0].status).toBe(0);
    // One office per client
    expect(await refusal(inT((ctx) => book().addAddress(ctx, 'client', c.id, { addressType: 'Billing', addressLine1: 'Second office', country: 'Germany' }))))
      .toBe('A client has one office address (Office or Billing): change that one, or disable it first');
    // The screens' routes need the party's rights
    const sales = api(await userWith('sales', ['client_read', 'client_update']));
    const added = await sales.post(`/address-contacts/client/${c.id}/contacts`, { firstName: 'Accounts desk', emailId: 'hetnpatel2004+brightaccounts@gmail.com', purposes: ['accounts', 'dispatch'] });
    expect([added.status, added.body.data.isPrimaryContact]).toEqual([201, false]);
    const listed = await sales.get(`/address-contacts/client/${c.id}`);
    expect(listed.body.data.addressTypes).toEqual(['Billing', 'Shipping', 'Office', 'Plant', 'Warehouse', 'Other']);
    expect((await sales.get(`/address-contacts/supplier/${s.t.local}`)).status).toBe(403);
    // Reading is not changing: the supplier's reader can't add to its book; a user with neither party's right can't reach it
    const reader = api(await userWith('reader', ['supplier_read']));
    expect((await reader.get(`/address-contacts/supplier/${s.t.local}`)).status).toBe(200);
    expect((await reader.post(`/address-contacts/supplier/${s.t.local}/contacts`, { firstName: 'Visitor', purposes: ['purchase'] })).status).toBe(403);
    expect((await api(await userWith('stranger', ['item_read'])).get(`/address-contacts/client/${c.id}`)).status).toBe(403);
    const buyer = api(await userWith('buyer', ['supplier_read', 'supplier_update']));
    expect((await buyer.post(`/address-contacts/supplier/${s.t.local}/addresses`, { addressType: 'Warehouse', addressLine1: 'Unit 2, Sanand', pincode: '382110' })).status).toBe(201);
    expect((await buyer.post(`/address-contacts/supplier/${s.t.local}/addresses`, { addressType: 'Plant', addressLine1: 'Unit 3', pincode: '0123' })).body.message).toBe('Not a valid PIN code: 0123');
    expect((await supplierRow(s.t.local)).factory_address).toBe('Unit 2, Sanand');
  });

  test('RFQs and POs are emailed to the supplier\'s purchase contacts (the first as To, the others copied), else its primary contact, else its own email', async () => {
    await owner.query(`update suppliers set email = 'patelaryan2707+gbhoffice@gmail.com' where id = $1`, [s.t.local]);
    await owner.query(`update suppliers set email = 'patelaryan2707+shreeoffice@gmail.com' where id = $1`, [s.t.mumbai]);
    await inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Accounts', emailId: 'patelaryan2707+gbhaccounts@gmail.com', purposes: ['accounts'] }));
    await inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Zeel', emailId: 'patelaryan2707+zeel@gmail.com', purposes: ['purchase', 'quality'] }));
    await inT((ctx) => book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Buying desk', emailId: 'patelaryan2707+gbhbuy@gmail.com', purposes: ['purchase'], isPrimaryContact: true }));
    await inT(async (ctx) => book().setContactStatus(ctx, 'supplier', s.t.local, (await book().addContact(ctx, 'supplier', s.t.local, { firstName: 'Gone', emailId: 'patelaryan2707+gone@gmail.com', purposes: ['purchase'] })).id, 0));
    const { rfq } = await s.sentRfq();
    await app.get(EventDispatcher).drain();
    expect(mail.sent.map((m) => [m.to, m.cc ?? []]).sort()).toEqual([['patelaryan2707+gbhbuy@gmail.com', ['patelaryan2707+zeel@gmail.com']], ['patelaryan2707+shreeoffice@gmail.com', []]]);
    // The RFQ links the template of its code
    expect((await owner.query(`select payment_terms, payment_terms_template_id from rfqs where id = $1`, [rfq.id])).rows[0]).toEqual({ payment_terms: 'net_30', payment_terms_template_id: await templateId('net_30') });
    mail.clear();
    const { po } = await s.sentPo('local', { send: false });
    await s.inT(async (ctx) => app.get(PoService).send(ctx, po.id, 'email', await s.who('nita'), { cc: ['hetnpatel2004+boss@gmail.com'] }), 'nita');
    await app.get(EventDispatcher).drain();
    const order = mail.sent.find((m) => m.subject.startsWith('Purchase Order')) as { to: string; cc?: string[]; html: string };
    expect([order.to, [...(order.cc ?? [])].sort()]).toEqual(['patelaryan2707+gbhbuy@gmail.com', ['hetnpatel2004+boss@gmail.com', 'patelaryan2707+zeel@gmail.com']]);
    expect(order.html).toContain('Net 30 days (100% 30 days after invoice date)');
  });
});
