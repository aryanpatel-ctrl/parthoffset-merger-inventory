import { sql } from 'drizzle-orm';

/**
 * A machine's rate an hour with its crew (as F5's operating cost): the machine's cost and each crew member's labour.
 * SQL over a machines row aliased `m`; one copy for the receipts, the job's cost and the reports
 */
export const MACHINE_RATE = sql`(coalesce(m.cost_per_hour, 0) + coalesce(m.labour_rate_per_hour, 0) * greatest(coalesce(m.crew_size, 1), 1))`;
