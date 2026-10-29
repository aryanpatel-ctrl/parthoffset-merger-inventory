/**
 * The database guards, on an in-memory MongoDB (never a real one):
 *  - scripts/scriptDb.js, the maintenance scripts' one way in: MONGO_DB_NAME applied (MONGO_URI alone is the cluster's
 *    default database, the real one on our test system), dry run by default, --apply only with --confirm=<the
 *    database it is connected to>, and a dry run creates no collection or index;
 *  - db/connect.js (the server): REQUIRED_DB_NAME set and another database connected → it refuses to start;
 *  - core/config/database.js applies MONGO_DB_NAME too.
 */
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { connectScriptDb, flagValue } = require('../../scripts/scriptDb');
const connectDB = require('../../db/connect');

let server;
let base; // mongodb://127.0.0.1:<port>/ (no database in the path)
const quiet = () => {};
const ENV_KEYS = ['MONGO_URI', 'MONGO_DB_NAME', 'REQUIRED_DB_NAME'];
let savedEnv;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  base = server.getUri();
});
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
});
afterEach(async () => {
  ENV_KEYS.forEach((k) => { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; });
  jest.restoreAllMocks();
  await mongoose.disconnect();
});
afterAll(async () => {
  await server.stop();
});

describe('scripts/scriptDb.js connectScriptDb', () => {
  test('MONGO_DB_NAME picks the database, not the one in MONGO_URI; the name is printed; dry run by default', async () => {
    const lines = [];
    const env = { MONGO_URI: `${base}realdb`, MONGO_DB_NAME: 'scripttest' };
    const out = await connectScriptDb({ argv: ['node', 'x.js'], env, log: (l) => lines.push(l) });
    expect(out.dbName).toBe('scripttest');
    expect(mongoose.connection.name).toBe('scripttest');
    expect(out.db.databaseName).toBe('scripttest');
    expect(out.apply).toBe(false);
    expect(out.applyFlags).toBe('--apply --confirm=scripttest');
    expect(lines.join('\n')).toMatch(/Database: scripttest {2}\(dry run: nothing is written\)/);
    expect(lines.join('\n')).not.toMatch(/MONGO_DB_NAME is not set/);
  });

  test('without MONGO_DB_NAME it is on the database MONGO_URI names, and says so', async () => {
    const lines = [];
    const out = await connectScriptDb({ argv: [], env: { MONGO_URI: `${base}realdb` }, log: (l) => lines.push(l) });
    expect(out.dbName).toBe('realdb');
    expect(lines.join('\n')).toMatch(/MONGO_DB_NAME is not set: this is the database MONGO_URI names/);
  });

  test('--apply alone is refused, and the connection is closed (nothing can be written)', async () => {
    const env = { MONGO_URI: `${base}realdb`, MONGO_DB_NAME: 'scripttest' };
    const err = await connectScriptDb({ argv: ['--apply'], env, log: quiet }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.refused).toBe(true);
    expect(err.message).toMatch(/pass: --apply --confirm=scripttest/);
    expect(mongoose.connection.readyState).toBe(0);
  });

  test('--confirm must name the CONNECTED database: the URI\'s own (real) database or another name is refused', async () => {
    const env = { MONGO_URI: `${base}realdb`, MONGO_DB_NAME: 'scripttest' };
    for (const confirm of ['realdb', 'other', '', 'scripttest ']) {
      // eslint-disable-next-line no-await-in-loop
      const err = await connectScriptDb({ argv: ['--apply', `--confirm=${confirm}`], env, log: quiet }).catch((e) => e);
      expect(err.refused).toBe(true);
      expect(mongoose.connection.readyState).toBe(0);
    }
  });

  test('--apply --confirm=<connected database> writes', async () => {
    const env = { MONGO_URI: `${base}realdb`, MONGO_DB_NAME: 'scripttest' };
    const lines = [];
    const out = await connectScriptDb({ argv: ['node', 'x.js', '--apply', '--confirm=scripttest'], env, log: (l) => lines.push(l) });
    expect(out.apply).toBe(true);
    expect(lines.join('\n')).toMatch(/Database: scripttest {2}\(WRITES\)/);
  });

  test('a read-only script ignores --apply', async () => {
    const env = { MONGO_URI: base, MONGO_DB_NAME: 'scripttest' };
    const lines = [];
    const out = await connectScriptDb({ readOnly: true, argv: ['--apply'], env, log: (l) => lines.push(l) });
    expect(out.apply).toBe(false);
    expect(lines.join('\n')).toMatch(/read-only/);
  });

  test('no MONGO_URI: refused before connecting', async () => {
    const err = await connectScriptDb({ argv: [], env: {}, log: quiet }).catch((e) => e);
    expect(err.refused).toBe(true);
    expect(err.message).toMatch(/MONGO_URI/);
    expect(mongoose.connection.readyState).toBe(0);
  });

  test('a dry run creates no collection and no index when a script loads its models', async () => {
    const env = { MONGO_URI: base, MONGO_DB_NAME: 'scriptdry' };
    await connectScriptDb({ argv: [], env, log: quiet });
    const schema = new mongoose.Schema({ code: String });
    schema.index({ code: 1 }, { unique: true });
    const Probe = mongoose.model('ScriptDbProbe', schema);
    await Probe.init();
    await Probe.find({}).lean();
    const names = (await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    expect(names).not.toContain('scriptdbprobes');
    mongoose.deleteModel('ScriptDbProbe');
  });

  test('flagValue reads --name=value (values may hold spaces and =)', () => {
    expect(flagValue(['--company-name=Parth Offset', '--x'], '--company-name')).toBe('Parth Offset');
    expect(flagValue(['--confirm=a=b'], '--confirm')).toBe('a=b');
    expect(flagValue(['--confirm'], '--confirm')).toBeUndefined();
  });
});

describe('db/connect.js REQUIRED_DB_NAME', () => {
  const silence = () => {
    jest.spyOn(console, 'log').mockImplementation(quiet);
    jest.spyOn(console, 'error').mockImplementation(quiet);
  };

  test('another database than REQUIRED_DB_NAME: logs and exits 1 (refuses to start), connection closed', async () => {
    silence();
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    process.env.MONGO_URI = `${base}realdb`;
    delete process.env.MONGO_DB_NAME; // the settings lost MONGO_DB_NAME: the URI's own database would be used
    process.env.REQUIRED_DB_NAME = 'parthoffset_live_test';
    await connectDB(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/Refusing to start: connected to database "realdb", but this server must use "parthoffset_live_test"/));
    expect(mongoose.connection.readyState).toBe(0);
  });

  test('a mistyped MONGO_DB_NAME is refused too', async () => {
    silence();
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    process.env.MONGO_URI = base;
    process.env.MONGO_DB_NAME = 'parthoffset_live_tset';
    process.env.REQUIRED_DB_NAME = 'parthoffset_live_test';
    await connectDB(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  test('the required database: starts (no exit), on that database', async () => {
    silence();
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    process.env.MONGO_URI = `${base}realdb`;
    process.env.MONGO_DB_NAME = 'parthoffset_live_test';
    process.env.REQUIRED_DB_NAME = 'parthoffset_live_test';
    await connectDB(1);
    expect(exit).not.toHaveBeenCalled();
    expect(mongoose.connection.name).toBe('parthoffset_live_test');
    expect(mongoose.connection.readyState).toBe(1);
  });

  test('REQUIRED_DB_NAME not set (the factory\'s servers): no check, as before', async () => {
    silence();
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => {});
    process.env.MONGO_URI = `${base}factorydb`;
    delete process.env.MONGO_DB_NAME;
    delete process.env.REQUIRED_DB_NAME;
    await connectDB(1);
    expect(exit).not.toHaveBeenCalled();
    expect(mongoose.connection.name).toBe('factorydb');
  });
});

describe('core/config/database.js', () => {
  test('applies MONGO_DB_NAME (it used to connect to the database in MONGO_URI only)', async () => {
    jest.spyOn(console, 'log').mockImplementation(quiet);
    jest.spyOn(console, 'warn').mockImplementation(quiet);
    process.env.MONGO_URI = `${base}realdb`;
    process.env.MONGO_DB_NAME = 'scripttest';
    // app.config reads MONGO_URI when it is first required: load a fresh copy with the env set
    let core;
    jest.isolateModules(() => { core = require('../../core/config/database'); });
    const conn = await core.connectDB(1, 10);
    try {
      expect(conn.connection.name).toBe('scripttest');
    } finally {
      await conn.disconnect();
    }
  });
});
