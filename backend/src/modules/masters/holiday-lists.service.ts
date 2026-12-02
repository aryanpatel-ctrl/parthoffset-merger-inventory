import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { qualified } from '../../db/sql-helpers';
import { AuditService } from '../../core/audit/audit.service';
import { diff } from '../../core/audit/diff';
import { DomainError } from '../../core/domain-error';
import { OrgService } from '../../core/org/org.service';
import { addDays } from '../../common/local-dates';
import { masterName, optionalText, statusOf, textOf } from '../../common/fields';
import { Ctx } from '../../db/db.service';
import { companies, holidayLists, holidays, machines, plants, WEEKDAYS } from '../../db/schema';

export interface HolidayInput { holidayDate?: unknown; description?: unknown; weeklyOff?: unknown; isHalfDay?: unknown }
export interface HolidayListInput { holidayListName?: unknown; fromDate?: unknown; toDate?: unknown; weeklyOff?: unknown; isHalfDay?: unknown; holidays?: HolidayInput[] | null; reason?: unknown }
export interface HolidayDay { id: string; lineNo: number; holidayDate: string; description: string; weeklyOff: boolean; isHalfDay: boolean }
type DayRow = { holidayDate: string; description: string; weeklyOff: boolean; isHalfDay: boolean };
/** A day as the history shows it */
const dayWords = (h: DayRow) => `${h.holidayDate} ${h.description}${h.weeklyOff ? ' (weekly off)' : ''}${h.isHalfDay ? ' (half day)' : ''}`;

const TYPE = 'HOLIDAY_LIST';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A list spans at most this many days (five years: Add Weekly Holidays stays a few hundred rows) */
const MAX_SPAN_DAYS = 5 * 366;
const dateOf = (value: unknown, what: string): string => {
  const v = textOf(value).slice(0, 10);
  if (!DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)) || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) throw new DomainError(`${what} is a date like 2026-12-25`, 422);
  return v;
};
const weekdayOf = (value: unknown): (typeof WEEKDAYS)[number] | null => {
  const v = textOf(value);
  if (!v) return null;
  const found = WEEKDAYS.find((d) => d.toLowerCase() === v.toLowerCase());
  if (!found) throw new DomainError(`Weekly Off is a day of the week (${WEEKDAYS.join(', ')})`, 422);
  return found;
};
const dayName = (date: string) => WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];

/**
 * Master › Holiday List (ERPNext: Holiday List; migration 0234): a name once per company, its From Date and To Date,
 * its holidays (each a date between them, a description, whether a weekly off, whether a half day), Total Holidays (the
 * database keeps it, a half day 0.5),
 * Add Weekly Holidays (every date of a weekday between the dates, as ERPNext's Get Weekly Off Dates). A company and a
 * plant name a default one, a machine its own: capacity planning skips the days of the list that applies (the machine's,
 * else its plant's, else its company's). Made inactive, never deleted: whoever names it keeps it, no new one takes it.
 * Rights at the routes: holidayList_read, _create, _update
 */
@Injectable()
export class HolidayListsService {
  constructor(private readonly audit: AuditService, private readonly org: OrgService) {}

  private async rows(ctx: Ctx, ids?: string[]) {
    const found = await ctx.tx.select({
      id: holidayLists.id, holidayListName: holidayLists.holidayListName, fromDate: holidayLists.fromDate, toDate: holidayLists.toDate, weeklyOff: holidayLists.weeklyOff,
      isHalfDay: holidayLists.isHalfDay, totalHolidays: holidayLists.totalHolidays, status: holidayLists.status, createdAt: holidayLists.createdAt, updatedAt: holidayLists.updatedAt,
      // Who names it (ERPNext's connections): companies, plants and machines
      companies: sql<number>`(select count(*)::int from companies c where c.tenant_id = ${qualified(holidayLists.tenantId)} and c.default_holiday_list_id = ${qualified(holidayLists.id)})`,
      plants: sql<number>`(select count(*)::int from plants p where p.tenant_id = ${qualified(holidayLists.tenantId)} and p.default_holiday_list_id = ${qualified(holidayLists.id)})`,
      machines: sql<number>`(select count(*)::int from machines m where m.tenant_id = ${qualified(holidayLists.tenantId)} and m.holiday_list_id = ${qualified(holidayLists.id)})`,
    }).from(holidayLists).where(ids ? inArray(holidayLists.id, ids) : undefined).orderBy(asc(sql`lower(${holidayLists.holidayListName})`));
    return found.map((r) => ({ ...r, fromDate: String(r.fromDate), toDate: String(r.toDate), totalHolidays: Number(r.totalHolidays) }));
  }

  async days(ctx: Ctx, listId: string): Promise<HolidayDay[]> {
    const rows = await ctx.tx.select({ id: holidays.id, lineNo: holidays.lineNo, holidayDate: holidays.holidayDate, description: holidays.description, weeklyOff: holidays.weeklyOff, isHalfDay: holidays.isHalfDay })
      .from(holidays).where(eq(holidays.holidayListId, listId)).orderBy(asc(holidays.holidayDate));
    return rows.map((r) => ({ ...r, holidayDate: String(r.holidayDate) }));
  }

  async get(ctx: Ctx, id: string) {
    const [row] = await this.rows(ctx, [id]);
    if (!row) throw new DomainError('Holiday List not found', 404);
    return { ...row, holidays: await this.days(ctx, id) };
  }

  async list(ctx: Ctx, query: { statuses?: number[]; q?: unknown } = {}) {
    const q = textOf(query.q).toLowerCase();
    return (await this.rows(ctx))
      .filter((r) => !query.statuses?.length || query.statuses.includes(r.status))
      .filter((r) => !q || r.holidayListName.toLowerCase().includes(q));
  }

  /** The active ones for a Holiday List box (a company's, a plant's, a machine's) */
  async options(ctx: Ctx) {
    return (await this.rows(ctx)).filter((r) => r.status === 1).map((r) => ({ id: r.id, holidayListName: r.holidayListName, fromDate: r.fromDate, toDate: r.toDate }));
  }

  /** Who names it: its companies, plants and machines (ERPNext: the list's connections) */
  async usedBy(ctx: Ctx, id: string) {
    const [cs, ps, ms] = await Promise.all([
      ctx.tx.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.defaultHolidayListId, id)).orderBy(asc(companies.name)),
      ctx.tx.select({ id: plants.id, name: plants.name }).from(plants).where(eq(plants.defaultHolidayListId, id)).orderBy(asc(plants.name)),
      ctx.tx.select({ id: machines.id, name: machines.name }).from(machines).where(eq(machines.holidayListId, id)).orderBy(asc(machines.name)),
    ]);
    return { companies: cs, plants: ps, machines: ms };
  }

  /**
   * A list a company, plant or machine may name: an active one, or the one it has already (`keep`); undefined: not
   * given (kept); null or blank: none
   */
  async resolve(ctx: Ctx, given: unknown, keep: string | null): Promise<string | null | undefined> {
    if (given === undefined) return undefined;
    if (given === null || given === '') return null;
    const [r] = typeof given === 'string' ? await ctx.tx.select({ id: holidayLists.id, name: holidayLists.holidayListName, status: holidayLists.status }).from(holidayLists).where(sql`${holidayLists.id}::text = ${given}`).limit(1) : [];
    if (!r) throw new DomainError('Holiday List not found in Master › Holiday List', 404);
    if (r.status !== 1 && r.id !== keep) throw new DomainError(`Holiday List ${r.name} is inactive: choose an active one`, 422);
    return r.id;
  }

  /** The days checked: each between the dates, once, with a description; in date order */
  private daysOf(input: HolidayInput[], from: string, to: string) {
    if (!Array.isArray(input)) throw new DomainError('Holidays is a list of rows', 422);
    const seen = new Map<string, number>();
    const out = input.map((h, i) => {
      const at = `Holidays row ${i + 1}`;
      const holidayDate = dateOf(h?.holidayDate, `${at}: Date`);
      if (holidayDate < from || holidayDate > to) throw new DomainError(`${at}: ${holidayDate} is not between the From Date ${from} and the To Date ${to}`, 422);
      if (seen.has(holidayDate)) throw new DomainError(`${at}: ${holidayDate} is already row ${seen.get(holidayDate)}`, 422);
      seen.set(holidayDate, i + 1);
      const description = optionalText(h?.description, `${at}: Description`, 200) ?? '';
      if (!description) throw new DomainError(`${at}: give its Description`, 422);
      return { holidayDate, description, weeklyOff: h?.weeklyOff === true, isHalfDay: h?.isHalfDay === true };
    });
    return out.sort((a, b) => a.holidayDate.localeCompare(b.holidayDate));
  }

  /**
   * Its holidays as given: a date no longer there taken off, a date kept keeps its row (its id) with the words given, a
   * new date added; then numbered 1, 2 … in date order (ERPNext sorts them on save)
   */
  private async writeDays(ctx: Ctx, listId: string, days: DayRow[]) {
    const have = await this.days(ctx, listId);
    const want = new Map(days.map((d) => [d.holidayDate, d]));
    const gone = have.filter((h) => !want.has(h.holidayDate)).map((h) => h.id);
    if (gone.length) await ctx.tx.delete(holidays).where(inArray(holidays.id, gone));
    for (const h of have) {
      const d = want.get(h.holidayDate);
      if (d && (d.description !== h.description || d.weeklyOff !== h.weeklyOff || d.isHalfDay !== h.isHalfDay)) {
        await ctx.tx.update(holidays).set({ description: d.description, weeklyOff: d.weeklyOff, isHalfDay: d.isHalfDay }).where(eq(holidays.id, h.id));
      }
    }
    const kept = new Set(have.map((h) => h.holidayDate));
    const added = days.filter((d) => !kept.has(d.holidayDate));
    const top = have.reduce((m, h) => Math.max(m, h.lineNo), 0);
    // Added past the old numbers, then all renumbered in date order (moved out of the way first: one number per row)
    if (added.length) await ctx.tx.insert(holidays).values(added.map((d, i) => ({ tenantId: ctx.tenantId, holidayListId: listId, lineNo: top + i + 1, ...d })));
    await ctx.tx.execute(sql`update holidays set line_no = line_no + 1000000 where holiday_list_id = ${listId}`);
    await ctx.tx.execute(sql`update holidays h set line_no = n.rn from (select id, row_number() over (order by holiday_date) as rn from holidays where holiday_list_id = ${listId}) n where h.id = n.id`);
  }

  private datesOf(input: HolidayListInput, before?: { fromDate: string; toDate: string }) {
    const fromDate = input.fromDate === undefined && before ? before.fromDate : dateOf(input.fromDate, 'From Date');
    const toDate = input.toDate === undefined && before ? before.toDate : dateOf(input.toDate, 'To Date');
    if (toDate < fromDate) throw new DomainError(`To Date ${toDate} is before From Date ${fromDate}`, 422);
    if ((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000 > MAX_SPAN_DAYS) throw new DomainError('A Holiday List spans at most five years: make one a year', 422);
    return { fromDate, toDate };
  }

  private async assertFree(ctx: Ctx, name: string, exceptId?: string) {
    const [other] = await ctx.tx.select({ id: holidayLists.id, name: holidayLists.holidayListName, status: holidayLists.status }).from(holidayLists)
      .where(sql`lower(${holidayLists.holidayListName}) = lower(${name})`).limit(2);
    if (other && other.id !== exceptId) throw new DomainError(`Holiday List ${other.name} already exists${other.status === 1 ? '' : ' (inactive: make it active again instead)'}`, 409);
  }

  async create(ctx: Ctx, input: HolidayListInput) {
    const holidayListName = masterName(input.holidayListName, 'A Holiday List', 140);
    const { fromDate, toDate } = this.datesOf(input);
    const weeklyOff = weekdayOf(input.weeklyOff);
    const isHalfDay = input.isHalfDay === true;
    const days = this.daysOf(input.holidays ?? [], fromDate, toDate);
    await this.assertFree(ctx, holidayListName);
    const [row] = await ctx.tx.insert(holidayLists).values({ tenantId: ctx.tenantId, holidayListName, fromDate, toDate, weeklyOff, isHalfDay, createdBy: ctx.userId }).returning({ id: holidayLists.id });
    await this.writeDays(ctx, row.id, days);
    await this.audit.record(ctx, {
      docType: TYPE, docId: row.id, action: 'create', reason: optionalText(input.reason, 'Reason'),
      changes: [{ field: 'holidayListName', from: null, to: holidayListName }, { field: 'fromDate', from: null, to: fromDate }, { field: 'toDate', from: null, to: toDate }, { field: 'totalHolidays', from: null, to: days.reduce((n, d) => n + (d.isHalfDay ? 0.5 : 1), 0) }],
    });
    return this.get(ctx, row.id);
  }

  /** Its name, dates, weekly off and (when given) its holidays, all at once */
  async update(ctx: Ctx, id: string, input: HolidayListInput) {
    const before = await this.get(ctx, id);
    const holidayListName = input.holidayListName === undefined ? before.holidayListName : masterName(input.holidayListName, 'A Holiday List', 140);
    const { fromDate, toDate } = this.datesOf(input, before);
    const weeklyOff = input.weeklyOff === undefined ? before.weeklyOff : weekdayOf(input.weeklyOff);
    const isHalfDay = input.isHalfDay === undefined ? before.isHalfDay : input.isHalfDay === true;
    const days = input.holidays === undefined || input.holidays === null ? null : this.daysOf(input.holidays, fromDate, toDate);
    if (!days) {
      const outside = before.holidays.find((h) => h.holidayDate < fromDate || h.holidayDate > toDate);
      if (outside) throw new DomainError(`Holiday ${outside.holidayDate} (${outside.description}) would not be between the From Date ${fromDate} and the To Date ${toDate}: take it off first`, 422);
    }
    if (holidayListName.toLowerCase() !== before.holidayListName.toLowerCase()) await this.assertFree(ctx, holidayListName, id);
    const changes = diff(before, { ...before, holidayListName, fromDate, toDate, weeklyOff, isHalfDay }, ['holidayListName', 'fromDate', 'toDate', 'weeklyOff', 'isHalfDay']);
    const was = before.holidays.map(dayWords);
    const now = days?.map(dayWords);
    if (now && JSON.stringify(was) !== JSON.stringify(now)) {
      changes.push({ field: 'holidays', from: was.filter((x) => !now.includes(x)), to: now.filter((x) => !was.includes(x)) });
    }
    if (!changes.length) return before;
    // The old days first (a narrower list would refuse them), then the dates, then the new days
    const dropped = days ? before.holidays.filter((h) => !days.some((d) => d.holidayDate === h.holidayDate)).map((h) => h.id) : [];
    if (dropped.length) await ctx.tx.delete(holidays).where(inArray(holidays.id, dropped));
    await ctx.tx.update(holidayLists).set({ holidayListName, fromDate, toDate, weeklyOff, isHalfDay, updatedAt: new Date() }).where(eq(holidayLists.id, id));
    if (days) await this.writeDays(ctx, id, days);
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes, reason: optionalText(input.reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * ERPNext's Add to Holidays (Get Weekly Off Dates): every date of that weekday between From Date and To Date that is
   * not a holiday yet, described by the weekday's name, as a weekly off; the list keeps the weekday as its Weekly Off
   */
  async addWeeklyHolidays(ctx: Ctx, id: string, input: { weeklyOff?: unknown; isHalfDay?: unknown; reason?: unknown }) {
    const before = await this.get(ctx, id);
    const weeklyOff = weekdayOf(input.weeklyOff ?? before.weeklyOff);
    // ERPNext: the list's Is Half Day goes on every weekly off it adds
    const isHalfDay = input.isHalfDay === undefined ? before.isHalfDay : input.isHalfDay === true;
    if (!weeklyOff) throw new DomainError('Choose the Weekly Off day first', 422);
    const have = new Set(before.holidays.map((h) => h.holidayDate));
    const added: string[] = [];
    for (let d = before.fromDate; d <= before.toDate; d = addDays(d, 1)) if (dayName(d) === weeklyOff && !have.has(d)) added.push(d);
    const fresh = added.map((d) => ({ holidayDate: d, description: weeklyOff, weeklyOff: true, isHalfDay }));
    const days = [...before.holidays.map((h) => ({ holidayDate: h.holidayDate, description: h.description, weeklyOff: h.weeklyOff, isHalfDay: h.isHalfDay })), ...fresh];
    if (added.length) await this.writeDays(ctx, id, days);
    const listChanged = weeklyOff !== before.weeklyOff || isHalfDay !== before.isHalfDay;
    if (listChanged) await ctx.tx.update(holidayLists).set({ weeklyOff, isHalfDay, updatedAt: new Date() }).where(eq(holidayLists.id, id));
    if (added.length || listChanged) {
      await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', reason: optionalText(input.reason, 'Reason'), changes: [
        ...(weeklyOff !== before.weeklyOff ? [{ field: 'weeklyOff', from: before.weeklyOff, to: weeklyOff }] : []),
        ...(isHalfDay !== before.isHalfDay ? [{ field: 'isHalfDay', from: before.isHalfDay, to: isHalfDay }] : []),
        ...(added.length ? [{ field: 'holidays', from: [], to: fresh.map(dayWords) }] : []),
      ] });
    }
    return { ...(await this.get(ctx, id)), added: added.length };
  }

  async setStatus(ctx: Ctx, id: string, status: unknown, reason?: unknown) {
    const to = statusOf(status);
    const before = await this.get(ctx, id);
    if (before.status === to) return before;
    await ctx.tx.update(holidayLists).set({ status: to, updatedAt: new Date() }).where(eq(holidayLists.id, id));
    await this.audit.record(ctx, { docType: TYPE, docId: id, action: 'update', changes: [{ field: 'status', from: before.status, to }], reason: optionalText(reason, 'Reason') });
    return this.get(ctx, id);
  }

  /**
   * The list whose days a machine (or, none given, a plant) does not work (ERPNext: the Workstation's Holiday List,
   * else the Company's default): the machine's own, else its plant's default, else its company's default; null: none
   */
  async listFor(ctx: Ctx, plantId: string, machineId?: string | null): Promise<string | null> {
    const res = await ctx.tx.execute<{ id: string | null }>(sql`
      select coalesce(${machineId ? sql`(select m.holiday_list_id from machines m where m.id = ${machineId})` : sql`null::uuid`}, p.default_holiday_list_id, c.default_holiday_list_id) as id
      from plants p join companies c on c.id = p.company_id where p.id = ${plantId}`);
    return res.rows[0]?.id ?? null;
  }

  /** A list's holiday dates (YYYY-MM-DD) */
  async datesIn(ctx: Ctx, listId: string | null): Promise<string[]> {
    if (!listId) return [];
    return (await ctx.tx.select({ d: holidays.holidayDate }).from(holidays).where(eq(holidays.holidayListId, listId)).orderBy(asc(holidays.holidayDate))).map((r) => String(r.d));
  }

  /**
   * One holiday added to a plant's default list (Machine Planning's Add holiday): the plant's list ("<plant> Holidays",
   * made the plant's default when it has none of its own: a company's list is not changed from a plant's page), its
   * dates widened to the day's year when the day is outside them
   */
  async addPlantDay(ctx: Ctx, plantId: string, input: { day: string; name: string; isHalfDay?: boolean }) {
    const [plant] = await ctx.tx.select({ id: plants.id, name: plants.name, code: plants.code, listId: plants.defaultHolidayListId }).from(plants).where(eq(plants.id, plantId)).limit(1);
    if (!plant) throw new DomainError('Plant not found', 404);
    const day = dateOf(input.day, 'The day');
    const yearFrom = `${day.slice(0, 4)}-01-01`;
    const yearTo = `${day.slice(0, 4)}-12-31`;
    let listId = plant.listId;
    if (!listId) {
      const base = `${plant.name.trim().replace(/\s+/g, ' ').slice(0, 100)} Holidays`;
      const [taken] = await ctx.tx.select({ id: holidayLists.id }).from(holidayLists).where(sql`lower(${holidayLists.holidayListName}) = lower(${base})`).limit(1);
      const made = await this.create(ctx, { holidayListName: taken ? `${base} (${plant.code})` : base, fromDate: yearFrom, toDate: yearTo, reason: `The holidays of ${plant.name} (Machine Planning)` });
      listId = made.id;
      // The plant is the organisation's (core): made its default there, recorded on the plant
      await this.org.updatePlant(ctx, plantId, { defaultHolidayListId: listId });
    }
    const list = await this.get(ctx, listId);
    const taken = list.holidays.find((h) => h.holidayDate === day);
    if (taken) throw new DomainError(`${day} is already a holiday (${taken.description})`, 409);
    await this.update(ctx, listId, {
      fromDate: day < list.fromDate ? yearFrom : list.fromDate, toDate: day > list.toDate ? yearTo : list.toDate,
      holidays: [...list.holidays, { holidayDate: day, description: input.name, weeklyOff: false, isHalfDay: input.isHalfDay === true }],
    });
    const [h] = await ctx.tx.select({ id: holidays.id }).from(holidays).where(and(eq(holidays.holidayListId, listId), eq(holidays.holidayDate, day))).limit(1);
    return { id: h.id, day, name: input.name, holidayListId: listId };
  }

  /** One holiday taken off its list (Machine Planning: a holiday clicked) */
  async removeDay(ctx: Ctx, holidayId: string) {
    const [h] = await ctx.tx.select({ listId: holidays.holidayListId, day: holidays.holidayDate }).from(holidays).where(eq(holidays.id, holidayId)).limit(1);
    if (!h) throw new DomainError('Holiday not found', 404);
    const list = await this.get(ctx, h.listId);
    await this.update(ctx, h.listId, { holidays: list.holidays.filter((x) => x.id !== holidayId) });
    return { holidayListId: h.listId, day: String(h.day) };
  }

  /** The plants whose default list holds this holiday (for the planner's rights) */
  async plantsOfDay(ctx: Ctx, holidayId: string): Promise<string[]> {
    const res = await ctx.tx.execute<{ id: string }>(sql`
      select p.id from holidays h join plants p on p.default_holiday_list_id = h.holiday_list_id where h.id = ${holidayId} order by p.code`);
    return res.rows.map((r) => r.id);
  }
}
