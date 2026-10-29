import { z } from 'zod';

/**
 * Every setting the platform reads, checked once at start: a missing or wrong value stops the start with its name,
 * never a half-working server.
 */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4300),
  // The app's own login: a role that does NOT bypass row-level security
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  // The company a login belongs to when the request names none (a single-company installation)
  DEFAULT_TENANT_CODE: z.string().min(1).optional(),
  // Test mode: /__test/session and /__test/reset for the parity tests; refused unless the database name ends in _test
  TEST_MODE: z.enum(['true', 'false']).default('false'),
  // Business events are processed every second in the background; tests turn it off and process them on demand
  OUTBOX_POLL: z.enum(['true', 'false']).default('true'),
});

export type Env = z.infer<typeof schema>;

export const loadEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Settings are not valid: ${problems}`);
  }
  return parsed.data;
};

export const ENV = Symbol('ENV');
