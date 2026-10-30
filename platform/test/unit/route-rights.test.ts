/**
 * Every route of the users admin, sign-in and change-log views says who may call it: @Public() (login, password
 * links), @RequirePermission(right), or @SignedIn() (your own account only: who am I, log out, your sessions, your
 * password). The code is read (the TypeScript parser), so a new route without one fails here. The current app's
 * audit and report routes had no check at all; these never do.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..', 'src');
const CONTROLLERS = ['modules/auth/auth.controller.ts', 'modules/users/users.controller.ts', 'modules/users/roles.controller.ts',
  'modules/users/people-masters.controller.ts', 'modules/users/audit.controller.ts'];
const HTTP = /^(Get|Post|Put|Patch|Delete)\(/;

type Route = { file: string; route: string; method: string; access: string[] };

const routesOf = (rel: string): Route[] => {
  const file = path.join(SRC, rel);
  const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const out: Route[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isMethodDeclaration(node)) {
      const decorators = (ts.getDecorators(node) ?? []).map((d) => d.expression.getText(sf));
      const route = decorators.find((d) => HTTP.test(d));
      if (route) out.push({ file: rel, route, method: node.name.getText(sf), access: decorators.filter((d) => /^(Public|RequirePermission|SignedIn)\(/.test(d)) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
};

const routes = CONTROLLERS.flatMap(routesOf);

describe('who may call each route', () => {
  test('the controllers are read', () => {
    expect(routes.length).toBeGreaterThan(40);
    expect(routes.find((r) => r.method === 'changes' && r.file.endsWith('audit.controller.ts'))?.access).toEqual(['RequirePermission(DELETELOGS_READ)']);
  });

  test('every route has exactly one of @Public(), @RequirePermission() or @SignedIn()', () => {
    expect(routes.filter((r) => r.access.length !== 1).map((r) => `${r.file} ${r.route} ${r.method}: ${r.access.join(', ') || 'none'}`)).toEqual([]);
  });

  test('without a right: only signing in, password links and your own account', () => {
    const open = routes.filter((r) => !r.access[0]?.startsWith('RequirePermission')).map((r) => `${r.access[0]} ${r.route}`).sort();
    expect(open).toEqual([
      "Public() Post('first-time-change-password')", "Public() Post('forgot-password')", "Public() Post('login')", "Public() Post('refresh')", "Public() Post('reset-password')",
      "SignedIn() Delete('sessions/:id')", "SignedIn() Get('me')", "SignedIn() Get('sessions')", "SignedIn() Post('change-password')", "SignedIn() Post('logout')",
      "SignedIn() Post('logout-everywhere')",
    ].sort());
  });

  test("a record's change history in the core needs audit_read", () => {
    const core = routesOf('core/core.controller.ts').find((r) => r.route === "Get('documents/:id/changes')");
    expect(core?.access).toEqual(["RequirePermission('audit_read')"]);
  });
});
