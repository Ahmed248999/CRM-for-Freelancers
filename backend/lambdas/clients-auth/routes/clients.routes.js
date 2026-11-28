// MVC Routers — Clients & Auth Lambda (Clients, Interactions & Proposals endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { requireRole } from '../../../shared/middleware/rbac.middleware.js';
import { createClientsController } from '../controllers/clients.controller.js';

export function createClientsRouter() {
  const router = express.Router();
  const controller = createClientsController();

  router.use(requireAuth, requireRole('freelancer'));

  router.get('/', controller.listClients);
  router.post('/', controller.createClient);
  router.get('/:id', controller.getClient);
  router.patch('/:id', controller.updateClient);
  router.patch('/:id/convert', controller.convertClient);
  router.delete('/:id', controller.deleteClient);

  return router;
}

export function createInteractionsRouter() {
  const router = express.Router();
  const controller = createClientsController();

  router.use(requireAuth, requireRole('freelancer'));

  router.get('/', controller.listInteractions);
  router.post('/', controller.createInteraction);
  router.delete('/:id', controller.deleteInteraction);

  return router;
}

export function createProposalsRouter() {
  const router = express.Router();
  const controller = createClientsController();

  router.use(requireAuth, requireRole('freelancer'));

  router.get('/', controller.listProposals);
  router.post('/', controller.createProposal);

  return router;
}
