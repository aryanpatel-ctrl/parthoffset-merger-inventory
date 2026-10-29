/**
 * Transactional outbox (the ERPNext "after_commit" idea, made durable).
 *
 *   enqueue(type, payload, { session })   inside the business transaction: the event commits with the write
 *   registerHandler(type, fn)             what the event does (fn(payload, event) — must be safe to run again)
 *   processPending()                      run due events once (the worker calls it; tests call it directly)
 *   startWorker() / stopWorker()          poll every few seconds (server.js)
 *   afterCommit(event)                    after the caller's transaction: run its event now, in the background
 *                                         (kick) — or, with MESSAGES_IN_BACKGROUND=false (the tests), right away and
 *                                         wait for it (runNow), so the caller gets the handler's result
 *
 * Failures: the handler's error is kept on the event, the event is retried with a growing delay (1, 2, 4, 8 … minutes)
 * up to maxAttempts, then marked failed for someone to look at. An event claimed by a worker that died is picked up
 * again after STALE_MS.
 */
const OutboxEvent = require('../models/outboxEvent.model');
const logger = require('./logger');

const handlers = new Map();
const STALE_MS = 10 * 60 * 1000;
let timer = null;
let running = false;
let again = false;

const registerHandler = (type, fn) => {
  handlers.set(type, fn);
};

const enqueue = async (type, payload = {}, { session = null, createdBy = null, runAfter = null, maxAttempts = 5 } = {}) => {
  const [event] = await OutboxEvent.create(
    [{ type, payload, createdBy: createdBy || undefined, runAfter: runAfter || new Date(), maxAttempts }],
    session ? { session } : {}
  );
  return event;
};

const backoffMs = (attempts) => Math.min(2 ** (attempts - 1), 64) * 60 * 1000;

const claimNext = async (now) => OutboxEvent.findOneAndUpdate(
  {
    $or: [
      { status: 'pending', runAfter: { $lte: now } },
      { status: 'processing', lockedAt: { $lte: new Date(now.getTime() - STALE_MS) } },
    ],
  },
  { $set: { status: 'processing', lockedAt: now } },
  { sort: { createdAt: 1 }, new: true }
);

const processOne = async (event, out = {}) => {
  const fn = handlers.get(event.type);
  const attempts = (event.attempts || 0) + 1;
  try {
    if (!fn) throw new Error(`No handler registered for outbox event type "${event.type}"`);
    out.result = await fn(event.payload || {}, event);
    await OutboxEvent.updateOne({ _id: event._id }, { $set: { status: 'done', doneAt: new Date(), attempts, lastError: undefined } });
    return 'done';
  } catch (error) {
    out.error = error;
    const failed = attempts >= (event.maxAttempts || 5) || !fn;
    await OutboxEvent.updateOne(
      { _id: event._id },
      { $set: { status: failed ? 'failed' : 'pending', attempts, lastError: String(error && error.message || error).slice(0, 2000), runAfter: new Date(Date.now() + backoffMs(attempts)) } }
    );
    logger[failed ? 'error' : 'warn']('Outbox event failed', { id: event._id, type: event.type, attempts, failed, error: error && error.message });
    return failed ? 'failed' : 'retry';
  }
};

/** Run due events now. @returns {{ done, retry, failed }} */
const processPending = async ({ limit = 50 } = {}) => {
  const counts = { done: 0, retry: 0, failed: 0 };
  for (let i = 0; i < limit; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const event = await claimNext(new Date());
    if (!event) break;
    // eslint-disable-next-line no-await-in-loop
    counts[await processOne(event)] += 1;
  }
  return counts;
};

/** Run due events until none is left; one run at a time (a kick during a run makes it go round once more) */
const drain = async () => {
  if (running) { again = true; return; }
  running = true;
  try {
    do {
      again = false;
      // eslint-disable-next-line no-await-in-loop
      await processPending();
    } while (again);
  } catch (error) {
    logger.error('Outbox worker failed', { error: error.message });
  } finally {
    running = false;
  }
};

/** Start on due events now instead of at the next poll (e.g. right after a Send button queued its messages) */
const kick = () => { setImmediate(drain); };

/** Resolves once no background run is going on (tests: run events by hand without racing the worker for them) */
const whenIdle = async () => {
  // eslint-disable-next-line no-await-in-loop
  while (running) await new Promise((resolve) => setTimeout(resolve, 20));
};

/**
 * Run one event now and wait for it: { status, result } (the handler's return value), or null when it is not
 * pending any more (another worker took it)
 */
const runNow = async (eventId) => {
  const event = await OutboxEvent.findOneAndUpdate({ _id: eventId, status: 'pending' }, { $set: { status: 'processing', lockedAt: new Date() } }, { new: true });
  if (!event) return null;
  const out = {};
  const status = await processOne(event, out);
  return { status, result: out.result, error: out.error };
};

/** Messages (and other side effects of a button) go out in the background unless MESSAGES_IN_BACKGROUND=false */
const inBackground = () => String(process.env.MESSAGES_IN_BACKGROUND || 'true').toLowerCase() !== 'false';

/** After the caller's transaction committed its event: start it now (background), or run it and return its result */
const afterCommit = async (event) => {
  if (!event) return null;
  if (inBackground()) { kick(); return null; }
  return runNow(event._id);
};

const startWorker = ({ intervalMs = 5000 } = {}) => {
  if (timer) return;
  timer = setInterval(drain, intervalMs);
  if (timer.unref) timer.unref();
  logger.info('Outbox worker started', { intervalMs, handlers: [...handlers.keys()] });
};

const stopWorker = () => {
  if (timer) clearInterval(timer);
  timer = null;
};

module.exports = { enqueue, registerHandler, processPending, startWorker, stopWorker, handlers, kick, whenIdle, runNow, afterCommit, inBackground };
