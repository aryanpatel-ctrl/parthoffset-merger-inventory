const mongoose = require('mongoose');
const { runInTransaction } = require('./txContext');

/**
 * Run fn(session) in a MongoDB transaction. The driver retries the whole function on transient
 * conflicts (e.g. two requests claiming the same document), so fn must be safe to re-run.
 */
const withTransaction = async (fn) => {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      // The session is also the "current transaction" for code that does not take it (document numbers)
      result = await runInTransaction(session, () => fn(session));
    });
    return result;
  } finally {
    await session.endSession();
  }
};

module.exports = withTransaction;
