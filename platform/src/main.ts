import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { EnvelopeExceptionFilter } from './common/http';
import { loadEnv } from './config/env';
import { requestScope } from './core/request/request-context';

export const createApp = async (env = loadEnv()) => {
  const app = await NestFactory.create(AppModule.forRoot(env), { logger: env.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'] });
  // Each request's own store (the impersonating administrator, for the change log), before any route
  app.use(requestScope);
  app.useGlobalFilters(new EnvelopeExceptionFilter());
  app.enableShutdownHooks();
  return app;
};

// Run directly (node dist/…): not when loaded by the tests
if (typeof require !== 'undefined' && require.main === module) {
  const env = loadEnv();
  createApp(env)
    .then((app) => app.listen(env.PORT))
    .then(() => console.log(`ParthOffset platform on http://localhost:${env.PORT}`))
    .catch((e) => { console.error(e); process.exit(1); });
}
