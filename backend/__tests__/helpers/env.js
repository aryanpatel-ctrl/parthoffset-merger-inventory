// Environment for tests: no .env is read; the services only need these to load
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret';
process.env.REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET || 'test-refresh-secret';
process.env.ENCRYPTION_SECRET = process.env.ENCRYPTION_SECRET || 'REMOVED';
process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
// Emails / WhatsApp of a Send button go out in the background on the server (2026-10-28); the tests send them before
// the answer (outbox.afterCommit runs the event at once) so they can check the outcome. Tests of the background path
// set it to 'true' themselves.
process.env.MESSAGES_IN_BACKGROUND = process.env.MESSAGES_IN_BACKGROUND || 'false';
// Quotation Review (2026-10-25): with no settings row the review is required, and the RFQ's own select-quote /
// generate-po refuse direct calls. The ~60 API tests that select on the RFQ test what comes after the award (PO, GRN,
// returns, debit notes), which reuses the RFQ awards unchanged, so without a row they run with the review off. The
// tests of the review itself (quotationReview, ladderForwardBack, the chaos walk) create the row and switch it on.
process.env.QUOTATION_REVIEW_DEFAULT = 'off';

// Supplier ID and Product Code are required on the masters since the merge with the team's code (2026-10-28); the
// app's create screens fill them (PARS0001 …, product codes by category). Test fixtures that make a supplier / product
// straight on the model get a unique code here when they give none (tests only: a global plugin, applied as each model
// is compiled)
const mongoose = require('mongoose');
let fixtureCode = 0;
mongoose.plugin((schema) => {
  const fill = (path, prefix) => {
    if (!schema.path(path)) return;
    schema.pre('validate', function fillFixtureCode() {
      if (this.isNew && !this[path]) {
        fixtureCode += 1;
        this[path] = `${prefix}${String(fixtureCode % 10000).padStart(4, '0')}`;
      }
    });
  };
  if (schema.path('supplierName')) fill('supplierCode', 'TSUP');
  if (schema.path('productName')) fill('productCode', 'TPRD');
});
