/**
 * The one way the maintenance scripts (scripts/*.js) open the database.
 *
 * - The same database as the server (db/connect.js): MONGO_URI from backend/.env, and MONGO_DB_NAME when it is set.
 *   MONGO_URI alone names the cluster's default database, which on our test system is the factory's REAL database,
 *   so a script that skipped MONGO_DB_NAME worked on the real data while the app showed the test data.
 * - It prints the database it is on, so the person running it sees where it works before anything happens.
 * - Dry run by default: a script writes only with --apply.
 * - --apply also needs --confirm=<database name>, the name of the database it is connected to (typed by hand), so a
 *   copied command or a wrong .env cannot write to another database by accident.
 *
 *   const { connectScriptDb, failScript } = require('./scriptDb');
 *   const { apply, db, dbName } = await connectScriptDb();             // a script that writes
 *   await connectScriptDb({ readOnly: true });                         // a report: --apply is not offered
 */
const mongoose = require('mongoose');

/** The value of --name=value on the command line, else undefined */
const flagValue = (argv, name) => {
  const arg = argv.find((a) => a.startsWith(`${name}=`));
  return arg === undefined ? undefined : arg.slice(name.length + 1);
};

/** An error the script prints as a plain sentence (no stack): the run was refused, nothing was written */
const refusal = (message) => Object.assign(new Error(message), { refused: true });

/**
 * Connect the scripts' mongoose to the app's database and read --apply / --confirm.
 * @param {Object} [options]
 * @param {boolean} [options.readOnly] - the script never writes: --apply is ignored and the run is labelled read-only
 * @param {string[]} [options.argv] - command line (default process.argv)
 * @param {Object} [options.env] - settings (default process.env)
 * @param {Function} [options.log] - printer (default console.log)
 * @param {Object} [options.connectOptions] - extra mongoose options
 * @returns {Promise<{ apply: boolean, dbName: string, db: Object, connection: Object, applyFlags: string }>}
 *   applyFlags: what to add to the command to write (for the script's "dry run" line)
 * @throws an Error with refused: true when MONGO_URI is missing or --confirm does not name the database
 */
const connectScriptDb = async ({ readOnly = false, argv = process.argv, env = process.env, log = console.log, connectOptions = {} } = {}) => {
  const uri = env.MONGO_URI;
  if (!uri) throw refusal('Set MONGO_URI in backend/.env (the database connection string).');
  const wanted = (env.MONGO_DB_NAME || '').trim();
  const apply = !readOnly && argv.includes('--apply');
  // autoIndex / autoCreate off: opening the models must not build indexes or create collections, so a dry run writes
  // nothing at all (a script that needs an index builds it itself, after --apply)
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false, ...connectOptions, ...(wanted ? { dbName: wanted } : {}) });
  const dbName = mongoose.connection.name;
  const mode = readOnly ? 'read-only: nothing is written' : apply ? 'WRITES' : 'dry run: nothing is written';
  log(`Database: ${dbName}  (${mode})${wanted ? '' : '\n  MONGO_DB_NAME is not set: this is the database MONGO_URI names (on a shared cluster, the real one).'}`);
  const applyFlags = `--apply --confirm=${dbName}`;
  if (apply && flagValue(argv, '--confirm') !== dbName) {
    await mongoose.disconnect();
    throw refusal(`Not run: --apply writes in database "${dbName}". To write there, pass: ${applyFlags}`);
  }
  return { apply, dbName, db: mongoose.connection.db, connection: mongoose.connection, applyFlags };
};

/** End a script that failed: a refusal as its sentence, anything else with its details; exit code 1 */
const failScript = async (error, code = 1) => {
  console.error(error && error.refused ? error.message : error);
  await mongoose.disconnect().catch(() => {});
  process.exit(code);
};

module.exports = { connectScriptDb, failScript, flagValue, refusal };
