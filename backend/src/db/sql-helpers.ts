import { AnyColumn, Column, getTableName, is, SQL, sql } from 'drizzle-orm';

/**
 * An outer query's column, written "<table or alias>"."<column>", for use inside a subquery of an sql`` fragment:
 *   sql`(select count(*) from machines m where m.holiday_list_id = ${qualified(holidayLists.id)})`
 *
 * Why: in a select of one table (no join) Drizzle writes the columns of a select field's sql`` without their table
 * ("id", not "holiday_lists"."id"; an alias(rfqs, 'r') the same). Inside a (select …), exists (…) or array(select …)
 * that bare name binds to the inner table when it has a column of that name (id, tenant_id, status …), so
 * m.holiday_list_id = "id" compares the machine with itself and the count reads 0. Written with its table the column
 * always means the outer row, join or no join; an alias gives its alias name. test/unit/sql-outer-columns.test.ts
 * fails on a column put in a subquery without it.
 *
 * An SQL expression (a helper taking "a column or an expression") is returned as it is.
 */
export const qualified = (column: AnyColumn | SQL): SQL => {
  if (!is(column, Column)) return column as SQL;
  return sql`${sql.identifier(getTableName(column.table))}.${sql.identifier(column.name)}`;
};
