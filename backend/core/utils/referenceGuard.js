const mongoose = require('mongoose');
const ApiError = require('./ApiError');

/**
 * Reference guard: refuse to delete a record while open documents still use it.
 *
 * A reference is { model, field, extraFilter, numberField }:
 * - model:       registered Mongoose model name (looked up lazily, so no require cycles)
 * - field:       path holding the id; an array of paths means "any of them" ($or)
 * - extraFilter: what counts as "open" for that document (e.g. { poStatus: { $nin: ['received', 'cancelled'] } });
 *                soft-deleted documents (status 2) are always excluded
 * - numberField: field shown as an example in the message (e.g. 'poNumber')
 */

const filterFor = (ref, id) => {
  const fields = Array.isArray(ref.field) ? ref.field : [ref.field];
  const match = fields.length === 1 ? { [fields[0]]: id } : { $or: fields.map((f) => ({ [f]: id })) };
  return { status: { $ne: 2 }, ...(ref.extraFilter || {}), ...match };
};

/**
 * Count open documents referencing `id`.
 * @returns {Promise<{ total: number, examples: string[] }>}
 */
const countReferences = async (refs, id, { session = null, maxExamples = 3 } = {}) => {
  const objectId = mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(String(id)) : id;
  let total = 0;
  const examples = [];
  for (const ref of refs) {
    if (!mongoose.modelNames().includes(ref.model)) continue;
    const Model = mongoose.model(ref.model);
    const filter = filterFor(ref, objectId);
    // eslint-disable-next-line no-await-in-loop
    const count = await Model.countDocuments(filter).session(session);
    if (!count) continue;
    total += count;
    if (examples.length < maxExamples) {
      // eslint-disable-next-line no-await-in-loop
      const docs = await Model.find(filter)
        .select(ref.numberField || '_id')
        .limit(maxExamples - examples.length)
        .session(session)
        .lean();
      docs.forEach((d) => examples.push(String((ref.numberField && d[ref.numberField]) || `${ref.label || ref.model} ${d._id}`)));
    }
  }
  return { total, examples };
};

/**
 * Throw 400 "<name> is used by N documents (e.g. PO-2026-0012). Disable it instead." when referenced.
 */
const assertNotReferenced = async (name, refs, id, options = {}) => {
  const { total, examples } = await countReferences(refs, id, options);
  if (total > 0) {
    throw ApiError.badRequest(
      `${name} is used by ${total} document${total === 1 ? '' : 's'}${examples.length ? ` (e.g. ${examples.join(', ')})` : ''}. Disable it instead.`
    );
  }
};

module.exports = { countReferences, assertNotReferenced };
