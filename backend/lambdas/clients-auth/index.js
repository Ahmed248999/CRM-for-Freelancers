// AWS Lambda entrypoint for clients-auth-lambda (Auth, Clients, Timeline, Proposals & Admin Microservice).

import serverless from 'serverless-http';
import { createServiceApp } from '../../shared/utils/appFactory.js';
import { flushCloudWatchLogs } from '../../shared/utils/logger.js';
import { createAuthRouter } from './routes/auth.routes.js';
import {
  createClientsRouter,
  createInteractionsRouter,
  createProposalsRouter,
} from './routes/clients.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';

export const app = createServiceApp('clients-auth-lambda', (expressApp) => {
  expressApp.use('/api/auth', createAuthRouter());
  expressApp.use('/api/clients', createClientsRouter());
  expressApp.use('/api/interactions', createInteractionsRouter());
  expressApp.use('/api/proposals', createProposalsRouter());
  expressApp.use('/api/admin', createAdminRouter());
});

const httpHandler = serverless(app);

export async function handler(event, context) {
  try {
    return await httpHandler(event, context);
  } finally {
    await flushCloudWatchLogs(1500);
  }
}
