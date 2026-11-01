import { defineConfig } from 'drizzle-kit';

// `npm run db:generate` writes the SQL of a schema change into drizzle/ (reviewed and committed like code)
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
});
