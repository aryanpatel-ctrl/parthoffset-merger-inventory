/**
 * Notification and dashboard rules (no database): which events notify whom and in which words (the current app's
 * ArtWork texts), and the dashboard's counting by scope (a company grant covers its plants, a plant grant that plant),
 * time zone and days.
 */
import { describe, expect, test } from 'vitest';
import { addDays, safeTimeZone, StatusRow, sumOf, tally } from '../../src/modules/dashboard/domain/dashboard-rules';
import { RULES } from '../../src/modules/notifications/domain/notification-rules';

const rule = (event: string) => RULES.find((r) => r.event === event) as (typeof RULES)[number];

describe('notification rules', () => {
  test('a client\'s ArtWork decision goes to its designer in the current app\'s words', () => {
    expect(rule('AW.decision').to).toBe('artwork_designer');
    expect(rule('AW.decision').build({ decision: 'approved', email: 'hetnpatel2004+client1@gmail.com', clientName: 'Test Contact' })).toEqual({ kind: 'Approved', message: 'Artwork has been approved by the client.', actor: 'Test Contact (hetnpatel2004+client1@gmail.com)' });
    expect(rule('AW.decision').build({ decision: 'correction_required', email: 'hetnpatel2004+client1@gmail.com', notes: 'logo bigger' })).toEqual({ kind: 'Correction Required', message: 'Artwork requires correction. "logo bigger"', actor: 'hetnpatel2004+client1@gmail.com' });
    expect(rule('AW.decision').build({ decision: 'rejected' })).toEqual({ kind: 'Rejected', message: 'Artwork has been rejected by client.', actor: 'Client' });
    expect(rule('AW.decision').build({ decision: 'maybe' })).toBeNull();
  });

  test('a vendor opening or answering a process step goes to its designer; a supplier\'s quote or decline to the RFQ\'s maker', () => {
    expect([rule('PS.view').to, rule('PS.response').to, rule('RFQ.supplier_quoted').to, rule('RFQ.supplier_declined').to]).toEqual(['step_designer', 'step_designer', 'document_owner', 'document_owner']);
    expect(rule('PS.view').build({ number: 'PS-2026-0001' })?.message).toBe('The vendor has opened/downloaded the file of PS-2026-0001.');
    expect(rule('PS.response').build({ number: 'PS-2026-0001', answer: 'needs_change', message: 'Gripper 10 mm?', email: 'patelaryan2707+plates@gmail.com' }))
      .toEqual({ kind: 'System Notification', message: 'Vendor has replied to PS-2026-0001: needs a change, "Gripper 10 mm?"', actor: 'patelaryan2707+plates@gmail.com' });
    expect(rule('RFQ.supplier_quoted').build({ number: 'RFQ-2026-0003', supplierName: 'Example Paper', quoteNumber: 'QT-2026-0007', revision: 1 })?.message).toBe('Example Paper sent quote QT-2026-0007 for RFQ-2026-0003');
    expect(rule('RFQ.supplier_quoted').build({ number: 'RFQ-2026-0003', supplierName: 'Example Paper', quoteNumber: 'QT-2026-0007', revision: 2, contactName: 'Sales Desk' })).toMatchObject({ message: 'Example Paper sent quote QT-2026-0007 (revision 2) for RFQ-2026-0003', actor: 'Sales Desk (Example Paper)' });
    expect(rule('RFQ.supplier_declined').build({ number: 'RFQ-2026-0003', supplierName: 'Example Paper', reason: 'No stock of 300 GSM' })?.message).toBe('Example Paper declined to quote for RFQ-2026-0003: No stock of 300 GSM');
  });

  test('one rule per event', () => {
    expect(new Set(RULES.map((r) => r.event)).size).toBe(RULES.length);
  });
});

describe('dashboard counting', () => {
  const rows: StatusRow[] = [
    { doc_type: 'MR', status: 'pending_approval', company_id: 'c1', plant_id: 'p1', n: 2 },
    { doc_type: 'MR', status: 'pending_approval', company_id: 'c1', plant_id: 'p2', n: 3 },
    { doc_type: 'MR', status: 'under_review', company_id: 'c2', plant_id: 'p9', n: 4 },
    { doc_type: 'MR', status: 'approved', company_id: 'c1', plant_id: 'p1', n: 7 },
    { doc_type: 'RFQ', status: 'sent', company_id: 'c1', plant_id: null, n: 5 },
  ];

  test('within a scope: everything, a company (all its plants and company-level documents), a plant', () => {
    expect(sumOf(tally(rows, 'MR', 'all'), ['pending_approval', 'under_review'])).toBe(9);
    expect(sumOf(tally(rows, 'MR', { companyIds: ['c1'], plantIds: [] }), ['pending_approval', 'under_review'])).toBe(5);
    expect(sumOf(tally(rows, 'MR', { companyIds: [], plantIds: ['p2', 'p9'] }), ['pending_approval', 'under_review'])).toBe(7);
    // A company-level document (no plant) is seen with a company grant only
    expect([sumOf(tally(rows, 'RFQ', { companyIds: ['c1'], plantIds: [] }), ['sent']), sumOf(tally(rows, 'RFQ', { companyIds: [], plantIds: ['p1'] }), ['sent'])]).toEqual([5, 0]);
    expect(sumOf(tally(rows, 'PO', 'all'), ['sent'])).toBe(0);
  });

  test('the browser\'s time zone when valid, else India; days back', () => {
    expect([safeTimeZone('Europe/London'), safeTimeZone('Mars/Base'), safeTimeZone(undefined), safeTimeZone('x'.repeat(65))]).toEqual(['Europe/London', 'Asia/Kolkata', 'Asia/Kolkata', 'Asia/Kolkata']);
    expect([addDays('2026-10-30', -30), addDays('2026-03-01', -1), addDays('2024-03-01', -1)]).toEqual(['2026-09-30', '2026-02-28', '2024-02-29']);
  });
});
