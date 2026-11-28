// Shared Express application factory for all 3 Lambda microservices.
// Enforces API Gateway stage-path normalization, 100 KB payload limit, CORS allowlist,
// CSRF guard, security headers, sanitized CloudWatch logging, and standardized error responses.

import express from 'express';
import cookieParser from 'cookie-parser';
import { corsMiddleware, csrfProtection } from '../middleware/csrf.middleware.js';
import { createLogger } from './logger.js';
import { createErrorHandler, notFoundHandler } from '../middleware/error.middleware.js';

function normalizeApiGatewayPath(req, res, next) {
  if (typeof req.url === 'string') {
    // Strip Floci/API Gateway REST proxy prefixes if forwarded into Lambda event.path:
    //   /restapis/<apiId>/<stage>/_user_request_/api/... -> /api/...
    //   /<stage>/api/...                                 -> /api/...
    req.url = req.url
      .replace(/^\/restapis\/[^/]+\/[^/]+\/_user_request_(?=\/api(?:\/|\?|$))/, '')
      .replace(/^\/(?:prod|dev|stage|staging|test)(?=\/api(?:\/|\?|$))/, '');
  }
  next();
}

export function createServiceApp(serviceName, mountRoutes) {
  const app = express();
  const logger = createLogger(serviceName);

  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Normalize API Gateway / Floci stage prefixes before routing
  app.use(normalizeApiGatewayPath);

  // Baseline security headers on all API responses
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Strict CORS (never wildcard * on authenticated routes)
  app.use(corsMiddleware);

  // Cookie parser & 100 KB max JSON payload limit
  app.use(cookieParser());
  app.use(express.json({ limit: '100kb', strict: true }));

  // Sanitized CloudWatch request/response logger
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      logger.info('http.request', {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        durationMs: Date.now() - start,
        userId: req.user?.id || null,
        role: req.user?.role || null,
      });
    });
    next();
  });

  // Mandatory CSRF defense on POST / PATCH / DELETE
  app.use(csrfProtection);

  // Mount service-specific routes
  mountRoutes(app, logger);

  // Standardized 404 & centralized error handler
  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}
