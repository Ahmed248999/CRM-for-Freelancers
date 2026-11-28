// MVC Router — Clients & Auth Lambda (Admin Governance endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../../shared/middleware/rbac.middleware.js';
import { createAdminController } from '../controllers/admin.controller.js';

export function createAdminRouter() {
  const router = express.Router();
  const controller = createAdminController();

  router.use(requireAuth, requireRole('admin'));

  router.get('/users', controller.listUsers);
  router.patch('/users/:id/status', controller.updateUserStatus);
  router.delete('/users/:id', controller.deleteUser);
  router.get('/audit-events', controller.listAuditEvents);
  router.get('/logs', controller.listLogs);

  return router;
}
