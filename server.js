// Local API Gateway & Static Frontend Server (Pure Node.js ESM, Port 3000).
// Mounts all 3 independent MVC Lambda microservice routers behind the exact same
// security middleware stack and serves the Vanilla HTML5/CSS3/ES6+ /frontend directory.
// Connects directly to Neon PostgreSQL when DATABASE_URL is configured, or runs
// real in-process PostgreSQL (PGlite) with backend/migrations/001_init.sql in preview mode.

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cookieParser from 'cookie-parser';
import { PGlite } from '@electric-sql/pglite';

import { setPoolOverride } from './backend/shared/config/db.js';
import { getEnvNumber, getValidHttpUrl, isValidPostgresUrl } from './backend/shared/config/env.js';
import { corsMiddleware, csrfProtection } from './backend/shared/middleware/csrf.middleware.js';
import { createLogger } from './backend/shared/utils/logger.js';
import { createErrorHandler, notFoundHandler } from './backend/shared/middleware/error.middleware.js';

import { createDealsRouter } from './backend/lambdas/pipeline/routes/deals.routes.js';
import { createAuthRouter } from './backend/lambdas/clients-auth/routes/auth.routes.js';
import {
  createClientsRouter,
  createInteractionsRouter,
  createProposalsRouter,
} from './backend/lambdas/clients-auth/routes/clients.routes.js';
import { createAdminRouter } from './backend/lambdas/clients-auth/routes/admin.routes.js';
import { createRemindersRouter } from './backend/lambdas/reminders-dashboard/routes/reminders.routes.js';
import {
  createDashboardRouter,
  createHealthRouter,
} from './backend/lambdas/reminders-dashboard/routes/dashboard.routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = getEnvNumber('PORT', 3000);
const logger = createLogger('local-api-gateway');

// Ensure cookies work smoothly in HTTPS iframe previews
const resolvedAppUrl = getValidHttpUrl('APP_URL', '');
if (resolvedAppUrl.startsWith('https://')) {
  process.env.COOKIE_SAMESITE = 'None';
  process.env.COOKIE_PARTITIONED = 'true';
  process.env.COOKIE_SECURE = 'true';
}

async function initDatabase() {
  if (isValidPostgresUrl(process.env.DATABASE_URL)) {
    logger.info('database.mode', { mode: 'neon_postgresql_tls' });
    return;
  }

  // Real embedded PostgreSQL engine running the exact 001_init.sql schema for zero-config preview
  const pgLite = new PGlite();
  const migrationPath = path.resolve(__dirname, 'backend', 'migrations', '001_init.sql');
  const schemaSql = fs.readFileSync(migrationPath, 'utf-8');
  await pgLite.exec(schemaSql);

  const normalizeResult = (res) => ({
    rows: res.rows ?? [],
    rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0),
  });

  // Serialize transactions cleanly on single-connection PGlite
  let txQueue = Promise.resolve();

  const adapter = {
    async query(text, params = []) {
      const res = await pgLite.query(text, params);
      return normalizeResult(res);
    },
    async connect() {
      let releaseLock;
      const waitTurn = txQueue;
      txQueue = new Promise((resolve) => {
        releaseLock = resolve;
      });
      await waitTurn;

      return {
        async query(text, params = []) {
          const res = await pgLite.query(text, params);
          return normalizeResult(res);
        },
        release() {
          releaseLock();
        },
      };
    },
  };

  setPoolOverride(adapter);
  logger.info('database.mode', { mode: 'embedded_pglite_preview' });
}

async function startServer() {
  await initDatabase();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Baseline security headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'"
    );
    next();
  });

  // Mount API routes with identical Lambda security middleware stack
  const apiRouter = express.Router();
  apiRouter.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  apiRouter.use(corsMiddleware);
  apiRouter.use(cookieParser());
  apiRouter.use(express.json({ limit: '100kb', strict: true }));
  apiRouter.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      logger.info('http.request', {
        method: req.method,
        path: `/api${req.path}`,
        status: res.statusCode,
        durationMs: Date.now() - start,
        userId: req.user?.id || null,
      });
    });
    next();
  });
  apiRouter.use(csrfProtection);

  // Lambda 1: pipeline-lambda (MVC)
  apiRouter.use('/deals', createDealsRouter(createLogger('pipeline-lambda')));

  // Lambda 2: clients-auth-lambda (MVC)
  apiRouter.use('/auth', createAuthRouter());
  apiRouter.use('/clients', createClientsRouter());
  apiRouter.use('/interactions', createInteractionsRouter());
  apiRouter.use('/proposals', createProposalsRouter());
  apiRouter.use('/admin', createAdminRouter());

  // Lambda 3: reminders-dashboard-lambda (MVC)
  apiRouter.use('/reminders', createRemindersRouter());
  apiRouter.use('/dashboard', createDashboardRouter(createLogger('reminders-dashboard-lambda')));
  apiRouter.use('/health', createHealthRouter(createLogger('reminders-dashboard-lambda')));

  apiRouter.use(notFoundHandler);
  apiRouter.use(createErrorHandler(logger));

  app.use('/api', apiRouter);

  // Serve Vanilla HTML5/CSS3/ES6+ frontend statically (identical to S3 hosting)
  const frontendDir = path.resolve(__dirname, 'frontend');
  app.use(express.static(frontendDir, { index: 'index.html' }));

  app.get('*', (req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });

  app.listen(PORT, '0.0.0.0', () => {
    logger.info('server.listening', { port: PORT });
  });
}

startServer().catch((err) => {
  logger.error('server.startup_failed', { errorName: err?.name || 'Error' });
  process.exit(1);
});
