import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * Finds every permission the platform checks, by reading the code (the TypeScript parser): the argument of
 * RequirePermission, assertCan, can and scopesFor, and of any function or method with a parameter named
 * `permission` (the controllers' "owned" helpers), worked out from string constants, imported constants and
 * templates of them (`${ORDER}_update`). An argument that can't be worked out from the code (a right built from a
 * kind, a rule's step) is reported as unresolved, with its file and text, for the test to name what it stands for.
 * Also the permissions of the approval steps a document type starts with (defaultSteps), whose "_own" right the
 * workflow checks, and the rights each document type names where it is registered (readRights: its readers, checked
 * by DocumentService.canRead for its history, flow, messages and files); a list not written out in the code is
 * reported as unresolved like any other.
 */
export interface PermissionSite {
  file: string;
  line: number;
  text: string;
  /** null: not worked out from the code */
  values: string[] | null;
}

const SRC = path.resolve(__dirname, '..', 'src');

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));

type FnDecl = { params: string[]; exported: boolean };
const UNRESOLVED = Symbol('unresolved');
const PASS = Symbol('pass');
type Value = string[] | typeof UNRESOLVED | typeof PASS;

export const scanPermissions = () => {
  const files = walk(SRC);
  const sources = new Map(files.map((f) => [f, ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true)]));
  const consts = new Map<string, Map<string, ts.Expression>>();
  const imports = new Map<string, Map<string, { file: string; name: string }>>();
  const localFns = new Map<string, Map<string, FnDecl>>();
  const exportedFns = new Map<string, FnDecl>();

  const resolveModule = (from: string, spec: string): string | null => {
    if (!spec.startsWith('.')) return null;
    const base = path.resolve(path.dirname(from), spec);
    return [`${base}.ts`, path.join(base, 'index.ts')].find((f) => sources.has(f)) ?? null;
  };
  const isExported = (node: ts.Node) => !!(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
  const paramNames = (fn: ts.SignatureDeclarationBase) => fn.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : ''));

  for (const [file, sf] of sources) {
    const c = new Map<string, ts.Expression>();
    const im = new Map<string, { file: string; name: string }>();
    const fns = new Map<string, FnDecl>();
    for (const st of sf.statements) {
      if (ts.isVariableStatement(st) && (st.declarationList.flags & ts.NodeFlags.Const)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || !d.initializer) continue;
          c.set(d.name.text, d.initializer);
          if (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) {
            const decl = { params: paramNames(d.initializer), exported: isExported(st) };
            fns.set(d.name.text, decl);
            if (decl.exported) exportedFns.set(d.name.text, decl);
          }
        }
      }
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause?.namedBindings && ts.isNamedImports(st.importClause.namedBindings)) {
        const target = resolveModule(file, st.moduleSpecifier.text);
        if (target) for (const el of st.importClause.namedBindings.elements) im.set(el.name.text, { file: target, name: (el.propertyName ?? el.name).text });
      }
      if (ts.isFunctionDeclaration(st) && st.name) {
        const decl = { params: paramNames(st), exported: isExported(st) };
        fns.set(st.name.text, decl);
        if (decl.exported) exportedFns.set(st.name.text, decl);
      }
    }
    // export { APPROVE as STOCK_ADJUSTMENT_APPROVE }: the constant under its exported name too
    for (const st of sf.statements) {
      if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) {
          const local = c.get((el.propertyName ?? el.name).text);
          if (local) c.set(el.name.text, local);
        }
      }
    }
    // Methods (the controllers' helpers), by name within their file
    const visit = (node: ts.Node) => {
      if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) fns.set(node.name.text, { params: paramNames(node), exported: false });
      ts.forEachChild(node, visit);
    };
    visit(sf);
    consts.set(file, c);
    imports.set(file, im);
    localFns.set(file, fns);
  }

  const constOf = (file: string, name: string, depth = 0): { file: string; expr: ts.Expression } | null => {
    const local = consts.get(file)?.get(name);
    if (local) return { file, expr: local };
    const imp = imports.get(file)?.get(name);
    if (imp && depth < 5) return constOf(imp.file, imp.name, depth + 1);
    return null;
  };

  /** The function a call names: the file's own declaration first, else an exported one */
  const fnOf = (file: string, call: ts.CallExpression): FnDecl | null => {
    const callee = call.expression;
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
    if (!name) return null;
    return localFns.get(file)?.get(name) ?? exportedFns.get(name) ?? null;
  };

  /** The parameters of the functions around a node, innermost first */
  const enclosingParams = (node: ts.Node): { params: string[]; isHelper: boolean }[] => {
    const out: { params: string[]; isHelper: boolean }[] = [];
    for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
      if (ts.isFunctionLike(n)) {
        const params = paramNames(n as ts.SignatureDeclarationBase);
        out.push({ params, isHelper: params.includes('permission') });
      }
    }
    return out;
  };

  const evaluate = (file: string, expr: ts.Expression, at: ts.Node, depth = 0): Value => {
    if (depth > 8) return UNRESOLVED;
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
    if (ts.isParenthesizedExpression(expr)) return evaluate(file, expr.expression, at, depth + 1);
    if (ts.isIdentifier(expr)) {
      const scopes = enclosingParams(at);
      const owner = scopes.find((s) => s.params.includes(expr.text));
      // A helper's own `permission` parameter: its callers are checked instead
      if (owner) return owner.isHelper && expr.text === 'permission' ? PASS : UNRESOLVED;
      const c = constOf(file, expr.text);
      return c ? evaluate(c.file, c.expr, c.expr, depth + 1) : UNRESOLVED;
    }
    if (ts.isTemplateExpression(expr)) {
      let out = expr.head.text;
      for (const span of expr.templateSpans) {
        const v = evaluate(file, span.expression, at, depth + 1);
        if (v === UNRESOLVED || v === PASS || v.length !== 1) return UNRESOLVED;
        out += v[0] + span.literal.text;
      }
      return [out];
    }
    return UNRESOLVED;
  };

  const sites: PermissionSite[] = [];
  const stepPermissions: string[] = [];
  const readRights: string[] = [];
  for (const [file, sf] of sources) {
    const rel = path.relative(SRC, file);
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const fn = fnOf(file, node);
        const index = fn ? fn.params.indexOf('permission') : -1;
        const arg = index >= 0 ? node.arguments[index] : undefined;
        if (arg) {
          const v = evaluate(file, arg, node);
          if (v !== PASS) {
            sites.push({ file: rel, line: sf.getLineAndCharacterOfPosition(arg.getStart()).line + 1, text: arg.getText(), values: v === UNRESOLVED ? null : v });
          }
        }
      }
      // The approval steps a document type starts with: { label, permission } in defaultSteps
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'permission'
        && ts.isObjectLiteralExpression(node.parent) && ts.isArrayLiteralExpression(node.parent.parent)
        && ts.isPropertyAssignment(node.parent.parent.parent) && ts.isIdentifier(node.parent.parent.parent.name) && node.parent.parent.parent.name.text === 'defaultSteps') {
        const v = evaluate(file, node.initializer, node);
        if (Array.isArray(v)) stepPermissions.push(...v);
        else sites.push({ file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.initializer.getText(), values: null });
      }
      // The rights a document type names for its readers: readRights: ['materialRequisition_read', …]
      if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'readRights') {
        const parts = ts.isArrayLiteralExpression(node.initializer) ? node.initializer.elements.map((e) => evaluate(file, e, node)) : [UNRESOLVED];
        if (parts.every(Array.isArray)) readRights.push(...(parts as string[][]).flat());
        else sites.push({ file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: node.initializer.getText(), values: null });
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { sites, stepPermissions: [...new Set(stepPermissions)], readRights: [...new Set(readRights)] };
};
