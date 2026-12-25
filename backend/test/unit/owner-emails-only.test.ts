import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * Owner's rule (2026-10-30): the only email addresses anywhere in this code, its tests, its docs and the parity kit
 * are patelaryan2707@gmail.com and hetnpatel2004@gmail.com (or their "+tag" forms when a test needs distinct ones),
 * so no test, fixture or seed can ever reach a real client, supplier or employee. Any other address, also the domain
 * half of one built in code from a template, fails this test.
 */
const PLATFORM = join(__dirname, '..', '..');
// The whole platform folder (code, tests, docs, scripts, migrations, settings) and the parity kit
const ROOTS = [PLATFORM, join(PLATFORM, '..', 'parity')];
// package-lock.json: npm's own list of package names (scoped packages look like the domain half of an address)
// whatsapp-session, .wwebjs_cache: a connected WhatsApp's login and the library's cache (git-ignored, not this code; Chrome keeps sockets there)
const SKIP = new Set(['node_modules', 'dist', 'results', '.git', 'package-lock.json', 'whatsapp-session', '.wwebjs_cache']);
const TEXT = /\.(ts|js|mjs|cjs|json|md)$/;
// "@" then a domain with a letters-only ending: an address, or the domain half of one built in code
// (a "+tag" may be built in code: patelaryan2707+${tag(purpose)}…)
const AT_DOMAIN = /([A-Za-z0-9._%+${}()-]*)@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9-])/g;
const OWNER = /^(patelaryan2707|hetnpatel2004)(\+[A-Za-z0-9._${}()-]*)?$/i;

const filesUnder = (path: string): string[] => {
  const s = statSync(path, { throwIfNoEntry: false });
  if (!s) return [];
  if (s.isFile()) return TEXT.test(path) ? [path] : [];
  return readdirSync(path).filter((n) => !SKIP.has(n)).flatMap((n) => filesUnder(join(path, n)));
};

describe('email addresses', () => {
  test('only the owner\'s two Gmail addresses, "+tag" forms included', () => {
    const files = ROOTS.flatMap(filesUnder);
    expect(files.length).toBeGreaterThan(50);
    const others = files.flatMap((file) => [...readFileSync(file, 'utf8').matchAll(AT_DOMAIN)]
      // an address written in brackets: the bracket is not part of it
      .filter(([, local, domain]) => !(domain.toLowerCase() === 'gmail.com' && OWNER.test(local.replace(/^\(+/, ''))))
      .map(([found]) => `${relative(join(PLATFORM, '..'), file)}: ${found}`));
    expect(others).toEqual([]);
  });
});
