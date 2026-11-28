// MVC Router — Pipeline Lambda (Deals endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../../shared/middleware/rbac.middleware.js';
import { createDealsController } from '../controllers/deals.controller.js';

export function createDealsRouter(logger) {
  const router = express.Router();
  const controller = createDealsController(logger);

  // Strict RBAC: Only freelancers can access CRM pipeline tables (Admins receive 403)
  router.use(requireAuth, requireRole('freelancer'));

  router.get('/', controller.listDeals);
  router.post('/', controller.createDeal);
  router.get('/:id', controller.getDeal);
  router.patch('/:id', controller.updateDeal);
  router.patch('/:id/stage', controller.transitionStage);
  router.delete('/:id', controller.deleteDeal);

  return router;
}
