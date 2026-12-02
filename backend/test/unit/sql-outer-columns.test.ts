/**
 * An outer column inside a subquery is written with its table (src/db/sql-helpers.ts, qualified). In a select of one
 * table Drizzle writes a select field's columns bare ("id"); inside a (select …), exists (…) or array(select …) a bare
 * name binds to the inner table when it has a column of that name, so the subquery silently reads the wrong rows (the
 * Holiday List and Payment Term masters counted 0 companies, plants, machines and templates, 2026-12-01).
 *
 * Read with TypeScript's own type checker: every sql`` template in src, every ${…} that sits inside a subquery of its
 * text and whose type is a Drizzle column (a table's, an alias's, or a helper's "column or expression" parameter)
 * fails here unless it is written ${qualified(…)}. A plain value (a parameter, an id) or a whole table is not a column
 * and passes.
 */
import path from 'node:path';
import ts from 'typescript';
import { eq, sql } from 'drizzle-orm';
import { alias, QueryBuilder } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { documents, holidayLists, rfqs } from '../../src/db/schema';
import { qualified } from '../../src/db/sql-helpers';

const ROOT = path.resolve(__dirname, '..', '..');

/** Where a subquery of a template's text starts: a ( followed by select (also exists (select, array(select, in (select) */
const SUBQUERY = /^\(\s*select\b/i;

/** Each column interpolated inside a subquery of an sql`` template in src: file:line and the expression */
const columnsInSubqueries = () => {
  const config = ts.getParsedCommandLineOfConfigFile(path.join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} });
  if (!config) throw new Error('tsconfig.json not read');
  const program = ts.createProgram(config.fileNames.filter((f) => f.startsWith(path.join(ROOT, 'src') + path.sep)), config.options);
  const checker = program.getTypeChecker();
  const isColumn = (e: ts.Expression) => {
    const type = checker.typeToString(checker.getTypeAtLocation(e), undefined, ts.TypeFormatFlags.NoTruncation);
    return /(^|[\s|(])(PgColumn|Pg\w+Column|Column|AnyColumn|AnyPgColumn)\b/.test(type) && !/TableWithColumns/.test(type);
  };
  const found: string[] = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(path.join(ROOT, 'src') + path.sep)) continue;
    const visit = (node: ts.Node) => {
      if (ts.isTaggedTemplateExpression(node) && node.tag.getText(file) === 'sql' && ts.isTemplateExpression(node.template)) {
        const { head, templateSpans } = node.template;
        const texts = [head.text, ...templateSpans.map((s) => s.literal.text)];
        // The depths at which an open subquery started; carried across the ${…} of the template
        let depth = 0;
        const open: number[] = [];
        texts.forEach((text, k) => {
          for (let i = 0; i < text.length; i++) {
            if (text[i] === '(') { depth++; if (SUBQUERY.test(text.slice(i))) open.push(depth); }
            else if (text[i] === ')') { if (open.at(-1) === depth) open.pop(); depth--; }
          }
          const span = templateSpans[k];
          if (span && open.length && isColumn(span.expression)) {
            const { line } = file.getLineAndCharacterOfPosition(span.expression.getStart(file));
            found.push(`${path.relative(ROOT, file.fileName)}:${line + 1} \${${span.expression.getText(file)}}`);
          }
        });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
};

describe('an outer column inside a subquery', () => {
  test('is written with its table everywhere in src (${qualified(column)})', () => {
    expect(columnsInSubqueries()).toEqual([]);
  }, 60000);
});

describe('qualified', () => {
  const qb = new QueryBuilder();
  const machinesOf = (id: Parameters<typeof qualified>[0]) => sql<number>`(select count(*)::int from machines m where m.holiday_list_id = ${id})`;

  test('a select of one table: Drizzle writes a bare column, qualified keeps its table', () => {
    const bare = qb.select({ id: holidayLists.id, n: machinesOf(holidayLists.id) }).from(holidayLists).toSQL().sql;
    // The bug the guard keeps out: "id" inside the subquery is the machine's own id
    expect(bare).toContain('m.holiday_list_id = "id")');
    const fixed = qb.select({ id: holidayLists.id, n: machinesOf(qualified(holidayLists.id)) }).from(holidayLists).toSQL().sql;
    expect(fixed).toContain('m.holiday_list_id = "holiday_lists"."id")');
  });

  test('the same with a join', () => {
    const joined = qb.select({ n: machinesOf(qualified(holidayLists.id)) }).from(holidayLists).innerJoin(documents, eq(documents.id, holidayLists.id)).toSQL().sql;
    expect(joined).toContain('m.holiday_list_id = "holiday_lists"."id")');
  });

  test('an alias gives its alias name', () => {
    const r = alias(rfqs, 'r');
    const query = qb.select({ n: sql`(select count(*) from rfq_lines l where l.rfq_id = ${qualified(r.id)})` }).from(r).toSQL().sql;
    expect(query).toBe('select (select count(*) from rfq_lines l where l.rfq_id = "r"."id") from "rfqs" "r"');
  });

  test('an expression is left as it is', () => {
    const expr = sql`coalesce(x, y)`;
    expect(qualified(expr)).toBe(expr);
  });
});
