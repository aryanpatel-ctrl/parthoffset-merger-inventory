/**
 * The transaction a piece of code runs in, without passing the session through every call (AsyncLocalStorage).
 * withTransaction sets it; document number generators read it, so a number is drawn INSIDE the transaction and
 * an aborted save (refused, failed, retried) gives its number back: no gaps in MR / PO / GRN / ... series
 * (ERPNext's naming series behave the same way).
 */
const { AsyncLocalStorage } = require('node:async_hooks');

const storage = new AsyncLocalStorage();

/** Run fn with `session` as the current transaction */
const runInTransaction = (session, fn) => storage.run(session, fn);

/** The session to use: the one given, else the current transaction's, else none */
const txSession = (explicit) => explicit || storage.getStore() || undefined;

module.exports = { runInTransaction, txSession };
