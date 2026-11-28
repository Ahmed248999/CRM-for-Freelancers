// MVC Router — Reminders & Dashboard Lambda (Reminders endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../../shared/middleware/rbac.middleware.js';
import { createRemindersController } from '../controllers/reminders.controller.js';

export function createRemindersRouter() {
  const router = express.Router();
  const controller = createRemindersController();

  router.use(requireAuth, requireRole('freelancer'));

  router.get('/', controller.listReminders);
  router.post('/', controller.createReminder);
  router.patch('/:id/status', controller.updateStatus);
  router.delete('/:id', controller.deleteReminder);

  return router;
}
