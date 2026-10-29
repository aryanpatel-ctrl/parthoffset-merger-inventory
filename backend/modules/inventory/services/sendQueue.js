/**
 * Shared by the background RFQ / PO messages (owner request 2026-10-28: a Send button waited ~2-4 s per email /
 * WhatsApp, one after another; now they are queued and sent in the background, several at once).
 */

/** Gmail / Meta could not be reached or said "try later": worth another go (the queue retries in 1, 2, 4 … minutes) */
const TEMPORARY = /timed? ?out|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ESOCKET|EAI_AGAIN|ENOTFOUND|socket hang up|Could not reach|did not answer in time|Greeting never received|try again later|temporar|rate limit|throttl|\b(421|450|451|452)\b/i;
const isTemporary = (error) => TEMPORARY.test(String(error || ''));

/** fn over items, at most `limit` at a time; results in the items' order */
const inParallel = async (items, limit, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return out;
};

/** The queue's last try for this event (or no queue at all): a failure is then final */
const isLastTry = (event) => !event || (event.attempts || 0) + 1 >= (event.maxAttempts || 5);

module.exports = { isTemporary, inParallel, isLastTry };
