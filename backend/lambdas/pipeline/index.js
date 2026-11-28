// AWS Lambda entrypoint for pipeline-lambda (Lead & Deal Pipeline Microservice).

import serverless from 'serverless-http';
import { createServiceApp } from '../../shared/utils/appFactory.js';
import { flushCloudWatchLogs } from '../../shared/utils/logger.js';
import { createDealsRouter } from './routes/deals.routes.js';

export const app = createServiceApp('pipeline-lambda', (expressApp, logger) => {
  expressApp.use('/api/deals', createDealsRouter(logger));
});

const httpHandler = serverless(app);

export async function handler(event, context) {
  try {
    return await httpHandler(event, context);
  } finally {
    await flushCloudWatchLogs(1500);
  }
}
