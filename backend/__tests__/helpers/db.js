/**
 * In-memory MongoDB for integration tests. A single-node replica set, because the inventory services run
 * their multi-document writes in transactions (withTransaction / session.withTransaction).
 *
 *   const db = require('../helpers/db');
 *   beforeAll(db.connect); afterEach(db.clear); afterAll(db.disconnect);
 */
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

let replSet = null;

const connect = async () => {
  if (replSet) return;
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri(), { dbName: 'parthoffset_test' });
  // Indexes (unique keys, partial filters) must exist for the behaviour under test to match production
  const models = Object.values(mongoose.models);
  await Promise.all(models.map((m) => m.syncIndexes().catch(() => {})));
};

/** Empty every collection (indexes stay) */
const clear = async () => {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
};

const disconnect = async () => {
  await mongoose.disconnect();
  if (replSet) await replSet.stop();
  replSet = null;
};

module.exports = { connect, clear, disconnect };
