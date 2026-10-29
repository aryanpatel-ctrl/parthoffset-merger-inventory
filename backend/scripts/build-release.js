/**
 * The backend as it goes to the production server (owner decision 2026-10-27: no readable code on the server).
 * Every committed file of the backend is taken (git ls-files: never .env, logs, uploads or local files); JavaScript is
 * minified file by file (comments gone, local names shortened, function names kept for logs and errors), the module
 * layout and every require stay as they are. Left out: the tests and the one-off root scripts (seed_* wipes a
 * database; check_* / cleanup_* / assign_* / update_* are developer tools), which never belong on a server.
 *
 *   node scripts/build-release.js <out dir>
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || '');
if (!process.argv[2]) {
  console.error('Usage: node scripts/build-release.js <out dir>');
  process.exit(2);
}
if (out === ROOT || out.startsWith(`${ROOT}${path.sep}`)) {
  console.error('The output folder must be outside the backend folder');
  process.exit(2);
}

const LEFT_OUT = [
  /^__tests__\//,
  /^\.github\//,
  /^(seed_|check_|cleanup_)[^/]*\.js$/,
  /^(assign|update)_role_permissions\.js$/,
  /^jest\.config\.js$/,
];

const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
  .filter((f) => !LEFT_OUT.some((rx) => rx.test(f)))
  .filter((f) => fs.existsSync(path.join(ROOT, f)));

fs.rmSync(out, { recursive: true, force: true });
let minified = 0;
let copied = 0;
for (const file of files) {
  const from = path.join(ROOT, file);
  const to = path.join(out, file);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  // Browser files of the supplier pages (public/) are served as they are; server code is minified
  if (file.endsWith('.js') && !file.startsWith('public/')) {
    const { code } = esbuild.transformSync(fs.readFileSync(from, 'utf8'), {
      loader: 'js', minify: true, keepNames: true, target: 'node20', legalComments: 'none', charset: 'utf8', sourcefile: file,
    });
    fs.writeFileSync(to, code);
    minified += 1;
  } else {
    fs.copyFileSync(from, to);
    copied += 1;
  }
}
console.log(`Backend release in ${out}: ${minified} files minified, ${copied} copied, ${files.length} in all`);
