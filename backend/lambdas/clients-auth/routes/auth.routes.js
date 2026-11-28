// MVC Router — Clients & Auth Lambda (Auth endpoints)

import express from 'express';
import { requireAuth } from '../../../shared/middleware/auth.middleware.js';
import { createAuthController } from '../controllers/auth.controller.js';

export function createAuthRouter() {
  const router = express.Router();
  const controller = createAuthController();

  router.get('/bootstrap-status', controller.getBootstrapStatus);
  router.post('/bootstrap-admin', controller.bootstrapAdmin);
  router.post('/register', controller.register);
  router.post('/login', controller.login);
  router.post('/logout', controller.logout);
  router.get('/me', requireAuth, controller.getMe);

  return router;
}
