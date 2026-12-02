import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, numeric, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './core';

/** ERPNext's weekday names (Holiday List › Weekly Off) */
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/**
 * Holiday Lists (ERPNext: Holiday List; migration 0234): a named list of days off between two dates, the days in its
 * holidays. A company and a plant name their default one, a machine (ERPNext: the Workstation) its own; capacity
 * planning books nothing on a day of the list that applies (the machine's, else its plant's, else its company's), unless
 * Allow Production on Holidays. total_holidays follows its rows (a trigger). Made inactive, never deleted
 */
export const holidayLists = pgTable('holiday_lists', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  holidayListName: text('holiday_list_name').notNull(),
  fromDate: date('from_date').notNull(),
  toDate: date('to_date').notNull(),
  // The weekday the last Add Weekly Holidays added (ERPNext's weekly_off select); none: not used
  weeklyOff: text('weekly_off'),
  // ERPNext's Is Half Day: the weekly offs Add to Holidays adds are half days (0238)
  isHalfDay: boolean('is_half_day').notNull().default(false),
  // A half day counts 0.5 (ERPNext's update_total_holidays; 0238)
  totalHolidays: numeric('total_holidays', { precision: 7, scale: 1 }).notNull().default('0'),
  status: integer('status').notNull().default(1),
  createdBy: uuid('created_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('holiday_lists_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('holiday_lists_name_key').on(t.tenantId, sql`lower(${t.holidayListName})`),
  check('holiday_lists_name', sql`${t.holidayListName} = btrim(${t.holidayListName}) and length(${t.holidayListName}) between 1 and 140`),
  check('holiday_lists_dates', sql`${t.toDate} >= ${t.fromDate}`),
  check('holiday_lists_weekly_off', sql`${t.weeklyOff} is null or ${t.weeklyOff} in ('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')`),
  check('holiday_lists_status', sql`${t.status} in (0, 1)`),
  check('holiday_lists_total', sql`${t.totalHolidays} >= 0`),
]);

/** One day of a Holiday List (ERPNext: Holiday): its date, between the list's from and to; why; whether a weekly off */
export const holidays = pgTable('holidays', {
  id: uuid('id').primaryKey().defaultRandom(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  holidayListId: uuid('holiday_list_id').notNull(),
  lineNo: integer('line_no').notNull(),
  holidayDate: date('holiday_date').notNull(),
  description: text('description').notNull(),
  weeklyOff: boolean('weekly_off').notNull().default(false),
  // ERPNext's Is Half Day: counts 0.5 in Total Holidays; capacity planning still keeps the whole day off, as ERPNext's
  // Workstation (0238)
  isHalfDay: boolean('is_half_day').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  unique('holidays_tenant_id').on(t.tenantId, t.id),
  uniqueIndex('holidays_day').on(t.holidayListId, t.holidayDate),
  uniqueIndex('holidays_line_no').on(t.holidayListId, t.lineNo),
  index('holidays_holiday_list_id_fk_idx').on(t.tenantId, t.holidayListId),
  check('holidays_line_no_positive', sql`${t.lineNo} > 0`),
  check('holidays_description', sql`length(btrim(${t.description})) between 1 and 200`),
  foreignKey({ name: 'holidays_list_fk', columns: [t.tenantId, t.holidayListId], foreignColumns: [holidayLists.tenantId, holidayLists.id] }).onDelete('cascade'),
]);
