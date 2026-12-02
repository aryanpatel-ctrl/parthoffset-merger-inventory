/**
 * Document types the tests register for themselves (a test job, test orders, a test MR …), with every status of their
 * lifecycles: documents.status is a foreign key to meta.doc_type_statuses (migration 0201), which holds the app's own
 * lifecycles only, so the test database adds these once (global-setup). A test that registers a new type adds it here.
 */
export const TEST_ONLY_DOC_STATUSES: Record<string, string[]> = {
  // test/fixtures/purchasing.ts, mr, rfq, production …
  TJOB: ['open', 'done', 'completed', 'cancelled'],
  // test/core.test.ts
  TORDER: ['pending', 'complete', 'cancelled'],
  TSOB: ['pending', 'complete', 'cancelled'],
  TPO: ['pending', 'complete', 'cancelled'],
  // test/artwork.test.ts
  TJS: ['open', 'cancelled'],
  // test/workflow.test.ts
  WMR: ['draft', 'pending_approval', 'approved', 'cancelled', 'closed'],
  // test/compat-rules-routings.test.ts
  TRULE: ['draft', 'pending_approval', 'approved'],
};

export const testOnlyStatusRows = (): [string, string][] => Object.entries(TEST_ONLY_DOC_STATUSES).flatMap(([type, statuses]) => statuses.map((s): [string, string] => [type, s]));
