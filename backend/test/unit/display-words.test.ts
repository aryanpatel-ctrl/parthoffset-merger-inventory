/**
 * The one display-words map (owner decision 2026-10-31): the platform's status and name values in the current app's
 * words, without a database. The owner's examples, each set's words, the rules that read more of a row (an RFQ's
 * quotes, a process step's kind and sendings), and a value a set does not have (written as the current downloads
 * write any status). That every lifecycle status of every document type has its word is checked with the app
 * (test/inventory-lists.test.ts).
 */
import { describe, expect, test } from 'vitest';
import { DISPLAY_WORDS, displayWord, processStepReportWord, rfqWord, rowWord, titleWords, WordSet } from '../../src/common/display-words';

describe('the owner\'s examples', () => {
  test('PO sent, quotation review pending and sent back, MR origin advance, RFQ quote progress, Foils / Emboss done', () => {
    expect(displayWord('po', 'sent')).toBe('Sent to Vendor');
    expect([displayWord('quotationReview', 'pending_review'), displayWord('quotationReview', 'pending'), displayWord('quotationReview', 'sent_back')]).toEqual(['Pending Review', 'Pending Review', 'Returned']);
    expect(displayWord('mrType', 'advance')).toBe('Advance Purchase');
    expect([rfqWord({ status: 'sent', suppliers: 3, quotes: 1, responses: 2 }), rfqWord({ status: 'sent', suppliers: 3, quotes: 2, responses: 3 })]).toEqual(['Partially Received', 'All Received']);
    expect([processStepReportWord({ kind: 'foils', status: 'done' }), processStepReportWord({ kind: 'emboss', status: 'done' })]).toEqual(['Sent', 'Sent']);
  });
});

describe('how a value becomes words (the current downloads\' _getDisplayStatus, small words and abbreviations kept)', () => {
  test('each word capitalised; to / for / of … in lower case inside; PO, QC, RFQ … as written; spaces and case aside; nothing for an empty value', () => {
    expect(['sent_to_vendor', 'pending_qc', 'sent_for_po', 'PENDING', 'approval_pending', 'a_word', ' in progress ', 'debit_note_raised', 'for_review'].map(titleWords))
      .toEqual(['Sent to Vendor', 'Pending QC', 'Sent for PO', 'Pending', 'Approval Pending', 'A Word', 'In Progress', 'Debit Note Raised', 'For Review']);
    expect([titleWords(''), titleWords('  '), titleWords(null), titleWords(undefined), titleWords(3)]).toEqual(['', '', '', '', '']);
  });

  test('a value a set does not have is written the same way; an empty one is nothing; a set is never read past its own values', () => {
    expect([displayWord('po', 'partly_closed'), displayWord('grn', 'qc_passed'), displayWord('po', ''), displayWord('po', null), displayWord('po', 7)]).toEqual(['Partly Closed', 'QC Passed', '', '', '']);
    expect([displayWord('po', 'constructor'), displayWord('po', 'toString'), displayWord('order', 'hasOwnProperty')]).toEqual(['Constructor', 'Tostring', 'Hasownproperty']);
  });
});

describe('each set\'s words', () => {
  test('the order flow: orders, SOBs, ArtWorks, Job Sheets, Job Cards', () => {
    expect(DISPLAY_WORDS.order).toEqual({ pending: 'Pending', complete: 'Complete', closed: 'Closed', cancelled: 'Cancelled' });
    expect(DISPLAY_WORDS.sob).toEqual({ pending: 'Pending', pending_approval: 'Pending Approval', complete: 'Complete', cancelled: 'Cancelled' });
    expect(DISPLAY_WORDS.artwork).toEqual({ pending: 'Pending', approval_pending: 'Approval Pending', approved: 'Approved', correction_required: 'Correction Required', rejected: 'Rejected', cancelled: 'Cancelled' });
    expect(DISPLAY_WORDS.jobSheet).toEqual({ pending: 'Pending', complete: 'Complete', cancelled: 'Cancelled' });
    expect(DISPLAY_WORDS.jobCard).toEqual({ open: 'Open', not_started: 'Not started', in_process: 'In process', stopped: 'Stopped', completed: 'Completed', complete: 'Complete', cancelled: 'Cancelled' });
  });

  test('buying and receiving: MRs, RFQs, reviews, POs, GRNs, returns, debit notes', () => {
    expect(['draft', 'pending_approval', 'under_review', 'approved', 'rejected', 'fulfilled', 'closed', 'cancelled', 'partly_rejected'].map((v) => displayWord('mr', v)))
      .toEqual(['Draft', 'Pending Approval', 'Under Review', 'Approved', 'Rejected', 'Fulfilled', 'Closed', 'Cancelled', 'Partly Rejected']);
    expect(DISPLAY_WORDS.mrType).toEqual({ job: 'Job Card', advance: 'Advance Purchase', supplementary: 'Supplementary', reorder: 'Re-order' });
    expect(['draft', 'sent', 'sent_for_review', 'closed', 'cancelled'].map((v) => displayWord('rfq', v))).toEqual(['Draft', 'Sent', 'Sent for Quotation Review', 'PO Generated', 'Cancelled']);
    expect(['pending_review', 'supplier_selected', 'sent_for_po', 'sent_back', 'cancelled'].map((v) => displayWord('quotationReview', v))).toEqual(['Pending Review', 'Selected', 'Sent for PO', 'Returned', 'Cancelled']);
    expect(['draft', 'sent', 'partially_received', 'received', 'closed', 'cancelled', 'on_hold'].map((v) => displayWord('po', v)))
      .toEqual(['Draft', 'Sent to Vendor', 'Partially Received', 'Received', 'Closed', 'Cancelled', 'On Hold']);
    expect(['draft', 'sent_to_qc', 'qc_done', 'cancelled'].map((v) => displayWord('grn', v))).toEqual(['Draft', 'Pending QC', 'Posted', 'Cancelled']);
    expect(['draft', 'sent', 'replacement_pending', 'debit_note_raised', 'closed'].map((v) => displayWord('purchaseReturn', v)))
      .toEqual(['Draft', 'Sent to Vendor', 'Replacement Pending', 'Debit Note Raised', 'Closed']);
    expect(['replacement', 'debit_note', 'mixed'].map((v) => displayWord('returnDecision', v))).toEqual(['Replacement', 'Debit Note', 'Mixed']);
    expect(['raised', 'settled'].map((v) => displayWord('debitNote', v))).toEqual(['Unsettled', 'Settled']);
  });

  test('stock: adjustments, counts, stock types, aging buckets; the message log', () => {
    expect(['draft', 'pending_approval', 'approved', 'rejected', 'posted', 'cancelled'].map((v) => displayWord('stockAdjustment', v)))
      .toEqual(['Draft', 'Pending Approval', 'Approved', 'Rejected', 'Posted', 'Cancelled']);
    expect(['draft', 'in_progress', 'pending_review', 'completed', 'cancelled'].map((v) => displayWord('stockCount', v))).toEqual(['Draft', 'In Progress', 'Pending Review', 'Completed', 'Cancelled']);
    expect(['unrestricted', 'quality', 'blocked'].map((v) => displayWord('stockType', v))).toEqual(['Unrestricted', 'Quality Inspection', 'Blocked']);
    expect(['0_30', '31_60', '61_90', '91_180', 'over_180'].map((v) => displayWord('agingBucket', v))).toEqual(['0–30 days', '31–60 days', '61–90 days', '91–180 days', 'Over 180 days']);
    expect([displayWord('message', 'skipped'), displayWord('messageChannel', 'whatsapp'), displayWord('messageDelivery', 'read')]).toEqual(['Not Sent', 'WhatsApp', 'Read']);
  });

  test('names: item types, adjustment types and reasons as the current app\'s screens name them', () => {
    expect(['paper', 'ink', 'films', 'packing', 'other'].map((v) => displayWord('itemType', v))).toEqual(['Paper', 'Ink & chemicals', 'Films & plates', 'Packing', 'Other']);
    expect(['increase', 'decrease', 'write_off', 'correction', 'opening', 'audit'].map((v) => displayWord('adjustmentType', v)))
      .toEqual(['Increase (add stock)', 'Decrease (remove stock)', 'Write off (damage / loss)', 'Correction', 'Opening balance', 'Physical count']);
    expect(['damaged', 'lost', 'found', 'other'].map((v) => displayWord('adjustmentReason', v))).toEqual(['Damaged stock', 'Lost / stolen', 'Found / recovered', 'Other']);
  });

  test('every word is written once per value and none is empty', () => {
    for (const [set, words] of Object.entries(DISPLAY_WORDS)) {
      for (const [value, word] of Object.entries(words)) {
        expect([set, value, typeof word === 'string' && word.trim() === word && word.length > 0]).toEqual([set, value, true]);
        expect(displayWord(set as WordSet, value)).toBe(word);
      }
    }
  });
});

describe('words that read more of the row', () => {
  test('an RFQ: sent with no quote "Sent", some still to answer "Partially Received", all answered "All Received" (declines count as answers); other statuses their words', () => {
    expect(rfqWord({ status: 'sent', suppliers: 2, quotes: 0, responses: 2 })).toBe('Sent');
    expect(rfqWord({ status: 'sent', suppliers: 2, quotes: 1, responses: 1 })).toBe('Partially Received');
    expect(rfqWord({ status: 'sent', suppliers: 2, quotes: 1, responses: 2 })).toBe('All Received');
    expect(rfqWord({ status: 'sent' })).toBe('Sent');
    expect(['draft', 'sent_for_review', 'closed', 'cancelled'].map((status) => rfqWord({ status, suppliers: 1, quotes: 1, responses: 1 })))
      .toEqual(['Draft', 'Sent for Quotation Review', 'PO Generated', 'Cancelled']);
  });

  test('a process step in its kind\'s download: Pending before it goes out; plates "Sent n" then Complete; a die drawing Pending until Complete; Foils and Emboss "Sent"', () => {
    const word = (kind: string, status: string, currentRound = 1) => processStepReportWord({ kind, status, currentRound });
    expect(['pending', 'sent', 'viewed', 'responded', 'done', 'cancelled'].map((s) => word('printing_plate', s, 2))).toEqual(['Pending', 'Sent 2', 'Sent 2', 'Sent 2', 'Complete', 'Cancelled']);
    expect([word('coating_plate', 'sent', 1), word('coating_plate', 'sent', 0), word('coating_plate', 'done')]).toEqual(['Sent 1', 'Sent', 'Complete']);
    expect(['pending', 'sent', 'responded', 'correction_required', 'rejected', 'approved', 'done', 'reused', 'cancelled'].map((s) => word('die_drawing', s)))
      .toEqual(['Pending', 'Pending', 'Pending', 'Pending', 'Pending', 'Complete', 'Complete', 'Reused', 'Cancelled']);
    expect(['pending', 'sent', 'viewed', 'responded', 'done', 'reused', 'cancelled'].map((s) => word('foils', s))).toEqual(['Pending', 'Sent', 'Sent', 'Sent', 'Sent', 'Reused', 'Cancelled']);
    expect(word('emboss', 'sent')).toBe('Sent');
    expect([processStepReportWord({ kind: 'foils', status: '' }), processStepReportWord({ kind: 'other', status: 'responded' })]).toEqual(['', 'Vendor Response Received']);
  });

  test('a column\'s words for a row: the field asked, with the row\'s other figures', () => {
    expect(rowWord('po', { stage: 'on_hold', status: 'sent' }, 'stage')).toBe('On Hold');
    expect(rowWord('rfqProgress', { status: 'sent', suppliers: 1, quotes: 1, responses: 1 }, 'status')).toBe('All Received');
    expect(rowWord('processStepReport', { kind: 'printing_plate', status: 'sent', currentRound: 3 }, 'status')).toBe('Sent 3');
    expect(rowWord('returnDecision', { decision: null }, 'decision')).toBe('');
    // A list of values: each in its words, comma-separated
    expect([rowWord('itemType', { itemTypes: ['ink', 'films'] }, 'itemTypes'), rowWord('itemType', { itemTypes: [] }, 'itemTypes')]).toEqual(['Ink & chemicals, Films & plates', '']);
  });
});
