// MVC Router — Reminders & Dashboard Lambda (Dashboard & Health endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../../shared/middleware/rbac.middleware.js';
import { createDashboardController } from '../controllers/dashboard.controller.js';

export function createDashboardRouter(logger) {
  const router = express.Router();
  const controller = createDashboardController(logger);

  router.get('/', requireAuth, requireRole('freelancer'), controller.getDashboard);

  return router;
}

export function createHealthRouter(logger) {
  const router = express.Router();
  const controller = createDashboardController(logger);

  router.get('/', controller.getHealth);

  return router;
}
