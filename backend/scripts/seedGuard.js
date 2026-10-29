/**
 * Guard for scripts that delete data.
 * - The connection string comes from the environment (.env), never from the code.
 * - The run must name the database it will wipe: --confirm-wipe=<database name>
 */
const dbNameOf = (uri) => {
  const match = String(uri || '').match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)/);
  return match ? decodeURIComponent(match[1]) : '';
};

const requireUri = (envName) => {
  const uri = process.env[envName];
  if (!uri) {
    console.error(`Set ${envName} in backend/.env (the database connection string). It is no longer stored in the code.`);
    process.exit(1);
  }
  return uri;
};

const confirmWipe = (uri) => {
  const dbName = dbNameOf(uri);
  const arg = process.argv.find((a) => a.startsWith('--confirm-wipe='));
  const confirmed = arg && arg.slice('--confirm-wipe='.length);
  if (!dbName || confirmed !== dbName) {
    console.error(`This script DELETES data in database "${dbName || '(unknown)'}".`);
    console.error(`To run it, pass: --confirm-wipe=${dbName || '<database name>'}`);
    process.exit(1);
  }
};

module.exports = { requireUri, confirmWipe, dbNameOf };
