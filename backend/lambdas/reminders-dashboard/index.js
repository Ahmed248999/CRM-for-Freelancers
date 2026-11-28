// AWS Lambda entrypoint for reminders-dashboard-lambda
// Handles BOTH:
//   1. API Gateway HTTP Proxy events (/api/reminders, /api/dashboard, /api/health)
//   2. Amazon SNS subscription events from ReminderAlertsTopic (Negotiating deal alerts)

import serverless from 'serverless-http';
import { createServiceApp } from '../../shared/utils/appFactory.js';
import { createLogger, flushCloudWatchLogs } from '../../shared/utils/logger.js';
import { createRemindersRouter } from './routes/reminders.routes.js';
import { createDashboardRouter, createHealthRouter } from './routes/dashboard.routes.js';

const serviceLogger = createLogger('reminders-dashboard-lambda');

export const app = createServiceApp('reminders-dashboard-lambda', (expressApp, logger) => {
  expressApp.use('/api/reminders', createRemindersRouter());
  expressApp.use('/api/dashboard', createDashboardRouter(logger));
  expressApp.use('/api/health', createHealthRouter(logger));
});

const httpHandler = serverless(app);

async function handleSnsEvent(event) {
  let processed = 0;

  for (const record of event.Records) {
    const sns = record?.Sns || {};
    let parsedMessage = null;
    try {
      parsedMessage = typeof sns.Message === 'string' ? JSON.parse(sns.Message) : sns.Message;
    } catch {
      parsedMessage = null;
    }

    // Emit sanitized CloudWatch structured JSON alert (zero PII or CRM notes)
    serviceLogger.info('sns.reminder_alert_processed', {
      messageId: sns.MessageId || null,
      topicArn: sns.TopicArn || null,
      eventType: parsedMessage?.eventType || 'UNKNOWN_EVENT',
      dealId: parsedMessage?.dealId || null,
      reminderId: parsedMessage?.reminderId || null,
      dueAt: parsedMessage?.dueAt || null,
    });
    processed += 1;
  }

  return {
    statusCode: 200,
    body: JSON.stringify({ processed }),
  };
}

export async function handler(event, context) {
  try {
    if (
      Array.isArray(event?.Records) &&
      event.Records.length > 0 &&
      (event.Records[0]?.EventSource === 'aws:sns' || Boolean(event.Records[0]?.Sns))
    ) {
      return await handleSnsEvent(event);
    }
    return await httpHandler(event, context);
  } finally {
    await flushCloudWatchLogs(1500);
  }
}
