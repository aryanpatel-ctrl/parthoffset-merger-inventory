const withTransaction = require('./withTransaction');

/**
 * Save a new document and draw its number in ONE transaction: if the save fails (validation, a conflict, a
 * crash) the number is given back, so the series has no gaps. Call it after the document's own checks.
 * @param {Model} Model - e.g. StockAdjustment
 * @param {string} field - the number field, e.g. 'adjustmentNumber'
 * @param {Function} generate - (session) => Promise<string>, e.g. (s) => StockAdjustment.generateAdjustmentNumber(s)
 * @param {Object} data - the document without its number
 */
const createNumbered = (Model, field, generate, data) => withTransaction(async (session) => {
  const [doc] = await Model.create([{ ...data, [field]: await generate(session) }], { session });
  return doc;
});

module.exports = createNumbered;
