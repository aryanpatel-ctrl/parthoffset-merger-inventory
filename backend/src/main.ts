import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import compression from 'compression';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { EnvelopeExceptionFilter } from './common/http';
import { loadEnv } from './config/env';
import { requestScope } from './core/request/request-context';

/**
 * The answers' own protection (an API of private business data): never cached by a browser or a proxy, never shown
 * in another site's frame, its type never guessed, no referrer sent on, no "Express" banner
 */
const securityHeaders = (_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  next();
};

/**
 * The platform's own API, versioned (SAP: a released service's version in its path): /api/v1/admin/… is today's
 * /admin/…, the path new screens and other systems call, so a later v2 can change a route without breaking them. The
 * current screens' /compat/admin, the public pages' /api/public and the webhooks keep their paths (links already sent)
 */
export const API_V1 = '/api/v1';
const apiVersion = (req: Request, _res: Response, next: NextFunction) => {
  if (req.url === `${API_V1}/admin` || req.url.startsWith(`${API_V1}/admin/`) || req.url.startsWith(`${API_V1}/admin?`)) req.url = req.url.slice(API_V1.length);
  next();
};

export const createApp = async (env = loadEnv()) => {
  // rawBody: the exact bytes of a JSON request are kept (req.rawBody), so Meta's webhook signature can be checked
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(env), { logger: env.NODE_ENV === 'test' ? ['error'] : ['log', 'warn', 'error'], rawBody: true, bodyParser: false });
  app.disable('x-powered-by');
  // The caller's real address behind the server's proxy (TRUST_PROXY): the failed-login lock-out counts per address
  if (env.TRUST_PROXY !== false) app.set('trust proxy', env.TRUST_PROXY);
  // Bodies up to BODY_LIMIT (the current app's 1 MB); larger is refused (413) before any route
  app.useBodyParser('json', { limit: env.BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: env.BODY_LIMIT, extended: true });
  app.use(securityHeaders);
  // Long answers go out compressed (a list of 3,200 inks: 2.6 MB → 0.07 MB), so a slow line shows them quickly; files
  // that are compressed already (PDF, Excel, pictures) and short answers go as they are
  app.use(compression({ threshold: 2048 }));
  app.use(apiVersion);
  // Each request's own store (the impersonating administrator, for the change log), before any route
  app.use(requestScope);
  // The current screens from their own site (CORS_ORIGINS): their token goes in the Authorization header, no cookies
  // Credentials allowed (only to these listed origins): the client's approval page sends its device cookie with its calls,
  // which is what ties a decision to the device that opened the link
  if (env.CORS_ORIGINS.length) app.enableCors({ origin: env.CORS_ORIGINS, credentials: true, exposedHeaders: ['Content-Disposition'] });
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
