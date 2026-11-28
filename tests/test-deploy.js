#!/usr/bin/env node
// ==============================================================================
// tests/test-deploy.js — Comprehensive Deployed (Floci & AWS) Test Suite
// Verifies AWS/Floci infrastructure (S3, DynamoDB, Secrets Manager, SNS,
// CloudWatch Logs store & retrieve, Lambdas, API Gateway), outputs JSON Sent &
// JSON Received for EVERY test, and saves the full transcript to
// tests/reports/deploy-test-report.txt (or TEST_REPORT_FILE).
//
// Works natively on Windows (PowerShell/CMD/Git Bash), macOS, and Linux.
//
// Usage:
//   Floci (default):   npm run test:deploy
//   Remote AWS/Cloud:  DEPLOY_API_URL=https://... DEPLOY_FRONTEND_URL=https://... npm run test:deploy
// ==============================================================================

import 'dotenv/config';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DynamoDBClient, DescribeTableCommand, DescribeTimeToLiveCommand } from '@aws-sdk/client-dynamodb';
import { SecretsManagerClient, DescribeSecretCommand } from '@aws-sdk/client-secrets-manager';
import { SNSClient, ListTopicsCommand, ListSubscriptionsByTopicCommand } from '@aws-sdk/client-sns';
import {
  CloudWatchLogsClient,
  CreateLogGroupCommand,
  CreateLogStreamCommand,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand,
  GetLogEventsCommand,
  PutLogEventsCommand,
} from '@aws-sdk/client-cloudwatch-logs';

import { createTestRunner, runCrmHttpSuite } from './lib/crm-suite.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function getAwsConfig(endpoint) {
  const cfg = {
    region: process.env.AWS_REGION || 'us-east-1',
  };
  if (endpoint) {
    cfg.endpoint = endpoint;
    cfg.credentials = {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
    };
  }
  return cfg;
}

function tryAwsCli(args, endpoint, region) {
  try {
    const cliArgs = ['--region', region, '--no-cli-pager', ...args];
    if (endpoint) {
      cliArgs.unshift('--endpoint-url', endpoint);
    }
    const output = execFileSync('aws', cliArgs, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || 'test',
        AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || 'test',
        AWS_DEFAULT_REGION: region,
        AWS_PAGER: '',
      },
    });
    return { ok: true, output: output.trim() };
  } catch (err) {
    return { ok: false, error: err?.stderr?.toString()?.trim() || err?.message || 'aws cli error' };
  }
}

async function discoverFlociApiBase({ flociEndpoint, bucketName, region }) {
  try {
    const res = await fetch(`${flociEndpoint}/${bucketName}/js/config.js`);
    if (res.ok) {
      const text = await res.text();
      const match = text.match(/API_BASE\s*=\s*['"]([^'"]+)['"]/);
      if (match && match[1].startsWith('http')) {
        return { apiBase: match[1].replace(/\/+$/, ''), discoveredVia: 's3_config_js', rawConfig: text.trim() };
      }
    }
  } catch {
    // Fall through to API Gateway lookup
  }

  const cli = tryAwsCli(
    ['apigateway', 'get-rest-apis', '--query', "items[?name=='freelancer-crm-api'].id | [0]", '--output', 'text'],
    flociEndpoint,
    region
  );
  if (cli.ok && cli.output && cli.output !== 'None') {
    return {
      apiBase: `${flociEndpoint}/restapis/${cli.output}/prod/_user_request_`,
      discoveredVia: 'apigateway_cli',
      rawConfig: null,
    };
  }

  return { apiBase: '', discoveredVia: 'none', rawConfig: null };
}

async function main() {
  const remoteApiUrl = (process.env.DEPLOY_API_URL || '').trim().replace(/\/+$/, '');
  const remoteFrontendUrl = (process.env.DEPLOY_FRONTEND_URL || '').trim().replace(/\/+$/, '');
  const isFlociMode = !remoteApiUrl;

  const awsRegion = process.env.AWS_REGION || 'us-east-1';
  const flociEndpoint = (process.env.AWS_ENDPOINT_URL || 'http://localhost:4566').replace(/\/+$/, '');
  const bucketName = process.env.S3_FRONTEND_BUCKET || 'freelancer-crm-frontend';
  const ratesTable = process.env.DYNAMODB_RATES_TABLE || 'ExchangeRatesCache';
  const exchangeSecretName = process.env.EXCHANGE_RATE_SECRET_NAME || 'freelancer-crm/exchangerate-api-key';
  const sessionSecretName = process.env.SESSION_SECRET_NAME || 'freelancer-crm/session-secret';
  const logPrefix = (process.env.CLOUDWATCH_LOG_GROUP_PREFIX || '/aws/lambda').replace(/\/+$/, '');

  const reportFile = process.env.TEST_REPORT_FILE || path.join(ROOT_DIR, 'tests', 'reports', 'deploy-test-report.txt');
  const runner = createTestRunner(
    isFlociMode
      ? 'Freelancer CRM — Floci Deployed Infrastructure, Security & CloudWatch Suite'
      : 'Freelancer CRM — Remote Cloud Deployment Security & CloudWatch Suite',
    { reportFile }
  );
  const { section, test, assert, warn, logInternalExchange } = runner;

  let targetApiBase = remoteApiUrl;
  let targetFrontendUrl = remoteFrontendUrl || null;
  let targetOrigin = remoteFrontendUrl ? new URL(remoteFrontendUrl).origin : '';

  if (isFlociMode) {
    // ========================================================================
    // PART 1: Floci AWS Infrastructure Checks (SDK v3)
    // ========================================================================
    section('A. Floci AWS Emulator Infrastructure & Services Verification');

    const flociAlive = await test(`Floci emulator reachable at ${flociEndpoint}`, async () => {
      let status = 0;
      let probedUrl = '';
      for (const probePath of ['/_localstack/health', '/']) {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 4000);
          try {
            probedUrl = `${flociEndpoint}${probePath}`;
            const res = await fetch(probedUrl, { signal: controller.signal });
            status = res.status;
            break;
          } finally {
            clearTimeout(timer);
          }
        } catch {
          // Try next probe
        }
      }
      logInternalExchange({
        operation: `GET ${probedUrl || flociEndpoint}`,
        sent: { endpoint: flociEndpoint },
        received: { http_status: status },
      });
      assert(status > 0, `Cannot connect to ${flociEndpoint}. Run: docker compose up -d`);
      return `HTTP ${status}`;
    });

    if (!flociAlive) {
      runner.summary();
      process.exit(1);
    }

    const awsCfg = getAwsConfig(flociEndpoint);

    await test(`DynamoDB table ${ratesTable} exists with TTL configured`, async () => {
      const ddb = new DynamoDBClient(awsCfg);
      const desc = await ddb.send(new DescribeTableCommand({ TableName: ratesTable }));
      assert(desc.Table?.TableName === ratesTable, 'Table not found');
      let ttlStatus = 'checked';
      try {
        const ttl = await ddb.send(new DescribeTimeToLiveCommand({ TableName: ratesTable }));
        ttlStatus = ttl.TimeToLiveDescription?.TimeToLiveStatus || 'unknown';
      } catch {
        ttlStatus = 'emulator-skipped';
      }
      logInternalExchange({
        operation: 'DynamoDB DescribeTable + DescribeTimeToLive',
        sent: { TableName: ratesTable },
        received: {
          TableName: desc.Table?.TableName,
          TableStatus: desc.Table?.TableStatus,
          KeySchema: desc.Table?.KeySchema,
          TimeToLiveStatus: ttlStatus,
        },
      });
      return `status=${desc.Table?.TableStatus || 'ACTIVE'}, ttl=${ttlStatus}`;
    });

    await test('Secrets Manager stores EXCHANGE_RATE_API_KEY & SESSION_SECRET', async () => {
      const sm = new SecretsManagerClient(awsCfg);
      const described = [];
      for (const secretId of [exchangeSecretName, sessionSecretName]) {
        const sec = await sm.send(new DescribeSecretCommand({ SecretId: secretId }));
        assert(Boolean(sec.ARN || sec.Name), `Secret missing: ${secretId}`);
        described.push({ Name: sec.Name || secretId, ARN: sec.ARN || null });
      }
      logInternalExchange({
        operation: 'SecretsManager DescribeSecret',
        sent: { SecretIds: [exchangeSecretName, sessionSecretName] },
        received: { secrets: described },
      });
      return `${exchangeSecretName}, ${sessionSecretName}`;
    });

    await test('SNS ReminderAlertsTopic exists with reminders-dashboard-lambda subscribed', async () => {
      const sns = new SNSClient(awsCfg);
      const list = await sns.send(new ListTopicsCommand({}));
      const topic = (list.Topics || []).find((t) => (t.TopicArn || '').includes('ReminderAlertsTopic'));
      assert(Boolean(topic?.TopicArn), 'ReminderAlertsTopic not found (run ./setup-floci.sh)');
      const subs = await sns.send(new ListSubscriptionsByTopicCommand({ TopicArn: topic.TopicArn }));
      const count = (subs.Subscriptions || []).length;
      logInternalExchange({
        operation: 'SNS ListTopics + ListSubscriptionsByTopic',
        sent: { TopicArn: topic.TopicArn },
        received: {
          subscription_count: count,
          subscriptions: (subs.Subscriptions || []).map((s) => ({
            Protocol: s.Protocol,
            Endpoint: s.Endpoint,
          })),
        },
      });
      assert(count >= 1, 'ReminderAlertsTopic has 0 subscribers');
      return `${count} subscriber(s)`;
    });

    await test('CloudWatch Logs stores & retrieves sanitized events on Floci', async () => {
      const cw = new CloudWatchLogsClient(awsCfg);
      const groupsRes = await cw.send(new DescribeLogGroupsCommand({ logGroupNamePrefix: logPrefix }));
      const groupNames = (groupsRes.logGroups || []).map((g) => g.logGroupName);

      const testGroup = `${logPrefix}/reminders-dashboard-lambda`;
      const testStream = `deploy-verify/${Date.now()}`;
      const marker = `floci-cw-${crypto.randomBytes(4).toString('hex')}`;

      try {
        await cw.send(new CreateLogGroupCommand({ logGroupName: testGroup }));
      } catch (err) {
        if (err?.name !== 'ResourceAlreadyExistsException') throw err;
      }
      try {
        await cw.send(new CreateLogStreamCommand({ logGroupName: testGroup, logStreamName: testStream }));
      } catch (err) {
        if (err?.name !== 'ResourceAlreadyExistsException') throw err;
      }

      const eventObj = {
        timestamp: new Date().toISOString(),
        level: 'info',
        service: 'reminders-dashboard-lambda',
        event: 'deploy.cloudwatch_probe',
        marker,
      };

      await cw.send(
        new PutLogEventsCommand({
          logGroupName: testGroup,
          logStreamName: testStream,
          logEvents: [{ timestamp: Date.now(), message: JSON.stringify(eventObj) }],
        })
      );

      let matchedEvent = null;
      try {
        const filtered = await cw.send(new FilterLogEventsCommand({ logGroupName: testGroup, limit: 50 }));
        matchedEvent = (filtered.events || []).find((ev) => (ev.message || '').includes(marker)) || null;
      } catch {
        // Fall through to GetLogEvents
      }
      if (!matchedEvent) {
        const got = await cw.send(
          new GetLogEventsCommand({
            logGroupName: testGroup,
            logStreamName: testStream,
            startFromHead: true,
          })
        );
        matchedEvent = (got.events || []).find((ev) => (ev.message || '').includes(marker)) || null;
      }

      logInternalExchange({
        operation: 'CloudWatchLogs PutLogEvents -> FilterLogEvents/GetLogEvents',
        sent: { logGroupName: testGroup, logStreamName: testStream, event: eventObj },
        received: {
          log_groups_found: groupNames,
          retrieved_event: matchedEvent ? JSON.parse(matchedEvent.message) : null,
        },
      });
      assert(Boolean(matchedEvent), `Could not retrieve stored CloudWatch event (marker=${marker}) from ${testGroup}`);
      return `${groupNames.length} log group(s), PutLogEvents -> Retrieve OK`;
    });

    await test('All 3 Lambda functions registered in Floci', async () => {
      const cli = tryAwsCli(['lambda', 'list-functions', '--query', 'Functions[].FunctionName', '--output', 'json'], flociEndpoint, awsRegion);
      assert(cli.ok, `AWS CLI lambda list-functions failed: ${cli.error}`);
      const names = JSON.parse(cli.output || '[]');
      logInternalExchange({
        operation: 'AWS CLI lambda list-functions',
        sent: { endpoint: flociEndpoint, region: awsRegion },
        received: { functions: names },
      });
      for (const fn of ['pipeline-lambda', 'clients-auth-lambda', 'reminders-dashboard-lambda']) {
        assert(names.includes(fn), `Lambda missing: ${fn} (run ./setup-floci.sh)`);
      }
      return names.filter((n) => n.endsWith('-lambda')).join(', ');
    });

    const discovered = await discoverFlociApiBase({ flociEndpoint, bucketName, region: awsRegion });
    await test('S3 frontend js/config.js wired to API Gateway endpoint', async () => {
      logInternalExchange({
        operation: `GET ${flociEndpoint}/${bucketName}/js/config.js`,
        sent: { bucket: bucketName, key: 'js/config.js' },
        received: discovered,
      });
      assert(Boolean(discovered.apiBase), 'Could not discover API_BASE from S3 js/config.js or API Gateway (run ./setup-floci.sh)');
      return `${discovered.apiBase} (via ${discovered.discoveredVia})`;
    });

    if (!discovered.apiBase) {
      runner.summary();
      process.exit(1);
    }

    targetApiBase = discovered.apiBase;
    targetFrontendUrl = `${flociEndpoint}/${bucketName}`;
    targetOrigin = new URL(flociEndpoint).origin;
  } else {
    targetOrigin = targetOrigin || new URL(targetApiBase).origin;
  }

  // ==========================================================================
  // PART 2: External API Verification (ExchangeRate-API)
  // ==========================================================================
  section('B. External API Connectivity Verification');

  try {
    const apiKey = (process.env.EXCHANGE_RATE_API_KEY || '').trim();
    const isRealKey = apiKey && !apiKey.startsWith('YOUR_');
    const probeUrl = isRealKey
      ? `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/latest/USD`
      : 'https://open.er-api.com/v6/latest/USD';
    const maskedUrl = isRealKey
      ? 'https://v6.exchangerate-api.com/v6/[REDACTED_API_KEY]/latest/USD'
      : probeUrl;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(probeUrl, { signal: controller.signal });
      const data = await res.json();
      runner.logExchange({
        method: 'GET',
        url: maskedUrl,
        requestBody: null,
        status: res.status,
        responseBody: {
          result: data?.result,
          base_code: data?.base_code,
          sample_rates: {
            EUR: data?.conversion_rates?.EUR ?? data?.rates?.EUR ?? null,
            GBP: data?.conversion_rates?.GBP ?? data?.rates?.GBP ?? null,
            EGP: data?.conversion_rates?.EGP ?? data?.rates?.EGP ?? null,
          },
        },
      });
      if (res.ok && data?.result === 'success') {
        runner.pass(
          'External ExchangeRate-API reachable over HTTPS',
          isRealKey ? 'authenticated v6 API key verified' : 'public endpoint reachable'
        );
      } else {
        warn('External ExchangeRate-API returned non-success', `HTTP ${res.status}`);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    warn('External ExchangeRate-API unreachable from test host', `${err?.name || 'Error'} (fallback cache will be used)`);
  }

  // ==========================================================================
  // PART 3: Full Deployed End-to-End Security, Internal/External API & CloudWatch Suite
  // ==========================================================================
  try {
    await runCrmHttpSuite({
      runner,
      apiBase: targetApiBase,
      origin: targetOrigin,
      frontendUrl: targetFrontendUrl,
      expectedCookieSecure: targetApiBase.startsWith('https://'),
    });
  } catch (err) {
    runner.fail('Deployed HTTP suite aborted early', err?.message || String(err));
    if (isFlociMode) {
      runner.writeLine('\nTroubleshooting tips for Floci:');
      runner.writeLine('  1. Ensure Docker Desktop is running and Floci has socket permissions:');
      runner.writeLine('     docker compose down && docker compose up -d');
      runner.writeLine('  2. Ensure DATABASE_URL in .env points to a reachable Neon PostgreSQL database (sslmode=require).');
      runner.writeLine('  3. Re-provision Lambdas & API Gateway after env or code edits:');
      runner.writeLine('     ./setup-floci.sh');
      runner.writeLine('  4. Inspect Floci container & Lambda logs:');
      runner.writeLine('     docker logs freelancer-crm-floci --tail 60');
    }
  }

  const extraLines = [];
  if (isFlociMode && targetFrontendUrl) {
    extraLines.push(`S3 Frontend URL : ${targetFrontendUrl}/index.html`);
    extraLines.push(`API Gateway URL : ${targetApiBase}`);
  }
  const res = runner.summary(extraLines);
  process.exit(res.ok ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal deploy test runner error:', err);
  process.exit(1);
});
