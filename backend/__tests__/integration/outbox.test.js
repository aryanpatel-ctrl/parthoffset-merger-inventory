/**
 * Transactional outbox (core/utils/outbox.js): an event enqueued inside a transaction commits with it (and dies
 * with a rollback), the worker runs the handler once, failures are retried with a delay and finally marked failed.
 */
const mongoose = require('mongoose');
const db = require('../helpers/db');
const outbox = require('../../core/utils/outbox');
const OutboxEvent = require('../../core/models/outboxEvent.model');
const withTransaction = require('../../core/utils/withTransaction');

beforeAll(db.connect);
afterEach(async () => { outbox.handlers.clear(); await db.clear(); });
afterAll(db.disconnect);

test('an event enqueued in a transaction that rolls back is never stored', async () => {
  await expect(withTransaction(async (session) => {
    await outbox.enqueue('test.event', { n: 1 }, { session });
    throw new Error('business rule failed');
  })).rejects.toThrow('business rule failed');
  expect(await OutboxEvent.countDocuments()).toBe(0);
});

test('a committed event is run once by the worker, with its payload', async () => {
  const seen = [];
  outbox.registerHandler('test.event', async (payload) => { seen.push(payload.n); });
  await withTransaction(async (session) => { await outbox.enqueue('test.event', { n: 7 }, { session }); });
  expect((await OutboxEvent.findOne().lean()).status).toBe('pending');
  expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
  expect(seen).toEqual([7]);
  expect((await OutboxEvent.findOne().lean())).toMatchObject({ status: 'done', attempts: 1 });
  expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 0 });
  expect(seen).toEqual([7]);
});

test('a failing handler is retried later, then marked failed after maxAttempts', async () => {
  let calls = 0;
  outbox.registerHandler('test.flaky', async () => { calls += 1; throw new Error('smtp down'); });
  const event = await outbox.enqueue('test.flaky', {}, { maxAttempts: 2 });
  expect(await outbox.processPending()).toEqual({ done: 0, retry: 1, failed: 0 });
  let stored = await OutboxEvent.findById(event._id).lean();
  expect(stored).toMatchObject({ status: 'pending', attempts: 1, lastError: 'smtp down' });
  expect(stored.runAfter.getTime()).toBeGreaterThan(Date.now() + 30 * 1000);
  // Not due yet: nothing runs
  expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 0 });
  await OutboxEvent.updateOne({ _id: event._id }, { $set: { runAfter: new Date(Date.now() - 1000) } });
  expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 1 });
  stored = await OutboxEvent.findById(event._id).lean();
  expect(stored).toMatchObject({ status: 'failed', attempts: 2 });
  expect(calls).toBe(2);
});

test('an event with no handler is marked failed, and a stale processing claim is picked up again', async () => {
  const orphan = await outbox.enqueue('nobody.handles.this', {});
  expect(await outbox.processPending()).toEqual({ done: 0, retry: 0, failed: 1 });
  expect((await OutboxEvent.findById(orphan._id).lean()).lastError).toMatch(/No handler/);

  let ran = 0;
  outbox.registerHandler('test.stale', async () => { ran += 1; });
  const stale = await outbox.enqueue('test.stale', {});
  await OutboxEvent.updateOne({ _id: stale._id }, { $set: { status: 'processing', lockedAt: new Date(Date.now() - 11 * 60 * 1000) } });
  expect(await outbox.processPending()).toEqual({ done: 1, retry: 0, failed: 0 });
  expect(ran).toBe(1);
  expect(mongoose.connection.readyState).toBe(1);
});
