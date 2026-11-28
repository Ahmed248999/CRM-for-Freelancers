#!/usr/bin/env node
// ==============================================================================
// tests/test-local.js — Comprehensive Local Security, Internal & External Test Suite
// Outputs JSON Sent & JSON Received for EVERY test and saves the full transcript
// to tests/reports/local-test-report.txt (or TEST_REPORT_FILE).
//
// Usage:
//   npm run test:local
//   LOCAL_URL=http://localhost:3000 node tests/test-local.js
// ==============================================================================

import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';

import { createTestRunner, runCrmHttpSuite } from './lib/crm-suite.js';
import { createLogger, flushCloudWatchLogs, retrieveCloudWatchLogs, sanitizeForLog } from '../backend/shared/utils/logger.js';
import { hashSessionToken } from '../backend/shared/middleware/auth.middleware.js';
import {
  assertAmount,
  assertCurrency,
  assertEmail,
  assertHttpsUrl,
  assertUuid,
  resolveSort,
  validateSearchQuery,
} from '../backend/shared/utils/validation.js';
import { convertToBaseCurrency, getExchangeRates } from '../backend/shared/utils/currency.js';
import { setPoolOverride } from '../backend/shared/config/db.js';
import { handler as remindersDashboardHandler } from '../backend/lambdas/reminders-dashboard/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function walkJsAndHtmlFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.build' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkJsAndHtmlFiles(full));
    } else if (/\.(js|html|css)$/i.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) return true;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function main() {
  const reportFile = process.env.TEST_REPORT_FILE || path.join(ROOT_DIR, 'tests', 'reports', 'local-test-report.txt');
  const runner = createTestRunner('Freelancer CRM — Local Full-Stack Security, Internal & External Test Suite', {
    reportFile,
  });
  const { section, test, assert, warn, logInternalExchange } = runner;

  // ==========================================================================
  // PART A: Static Codebase Security Audit (Internal)
  // ==========================================================================
  section('A. Static Codebase Security Audit (Internal)');

  await test('Frontend enforces zero innerHTML/outerHTML/document.write and zero browser-storage tokens', async () => {
    const files = walkJsAndHtmlFiles(path.join(ROOT_DIR, 'frontend'));
    assert(files.length > 0, 'No frontend files found');
    const forbidden = [
      { name: 'innerHTML', re: /\.innerHTML\b/ },
      { name: 'outerHTML', re: /\.outerHTML\b/ },
      { name: 'document.write', re: /document\.write\s*\(/ },
      { name: 'localStorage', re: /\blocalStorage\b/ },
      { name: 'sessionStorage', re: /\bsessionStorage\b/ },
      { name: 'eval()', re: /\beval\s*\(/ },
    ];
    for (const file of files) {
      const raw = fs.readFileSync(file, 'utf8');
      const codeOnly = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const rule of forbidden) {
        assert(!rule.re.test(codeOnly), `Forbidden ${rule.name} found in ${path.relative(ROOT_DIR, file)}`);
      }
    }
    logInternalExchange({
      operation: 'staticAudit(frontend/)',
      sent: { directory: 'frontend', rules: forbidden.map((r) => r.name) },
      received: { files_scanned: files.length, violations: 0 },
    });
    return `${files.length} frontend files verified clean`;
  });

  await test('Backend contains zero hardcoded secret literals and zero eval/Function execution', async () => {
    const files = walkJsAndHtmlFiles(path.join(ROOT_DIR, 'backend'));
    assert(files.length > 0, 'No backend files found');
    const forbidden = [
      { name: 'eval()', re: /\beval\s*\(/ },
      { name: 'new Function', re: /\bnew\s+Function\s*\(/ },
      { name: 'hardcoded AWS key', re: /\bAKIA[0-9A-Z]{16}\b/ },
      { name: 'hardcoded sk- key', re: /['"]sk-[a-zA-Z0-9]{20,}['"]/ },
    ];
    for (const file of files) {
      const raw = fs.readFileSync(file, 'utf8');
      const codeOnly = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
      for (const rule of forbidden) {
        assert(!rule.re.test(codeOnly), `${rule.name} found in ${path.relative(ROOT_DIR, file)}`);
      }
    }
    logInternalExchange({
      operation: 'staticAudit(backend/)',
      sent: { directory: 'backend', rules: forbidden.map((r) => r.name) },
      received: { files_scanned: files.length, violations: 0 },
    });
    return `${files.length} backend files verified clean`;
  });

  // ==========================================================================
  // PART B: Internal Unit Tests (Security Utilities, CloudWatch & Lambdas)
  // ==========================================================================
  section('B. Internal Unit Tests (Security, Validation, CloudWatch & Lambda Handlers)');

  await test('sanitizeForLog redacts credentials, cookies, tokens, secrets & PII recursively', async () => {
    const input = {
      password: 'MySecretPassword123!',
      cookie: 'crm_session=abcdef123456',
      authorization: 'Bearer secret-jwt',
      nested: {
        api_key: 'live-api-key-999',
        notes: 'Private client deal notes',
        email: 'private@client.dev',
        safeField: 'allowed-value',
      },
      longText: 'x'.repeat(400),
    };
    const out = sanitizeForLog(input);
    logInternalExchange({
      operation: 'sanitizeForLog(payload)',
      sent: { ...input, longText: `<string length=${input.longText.length}>` },
      received: out,
    });
    assert(out.password === '[REDACTED]', 'password not redacted');
    assert(out.cookie === '[REDACTED]', 'cookie not redacted');
    assert(out.authorization === '[REDACTED]', 'authorization not redacted');
    assert(out.nested.api_key === '[REDACTED]', 'nested api_key not redacted');
    assert(out.nested.notes === '[REDACTED]', 'nested notes not redacted');
    assert(out.nested.email === '[REDACTED]', 'nested email not redacted');
    assert(out.nested.safeField === 'allowed-value', 'safeField altered unexpectedly');
    assert(out.longText.endsWith('...[TRUNCATED]'), 'long string not truncated');
  });

  await test('hashSessionToken produces deterministic 64-char HMAC-SHA256 & SHA-256 digests', async () => {
    const hmac = hashSessionToken('raw-token-abc', 'super-secret-key');
    const sha = hashSessionToken('raw-token-abc', '');
    logInternalExchange({
      operation: 'hashSessionToken(rawToken, secret)',
      sent: { rawToken: 'raw-token-abc', secretProvided: true },
      received: { hmac_sha256: hmac, sha256: sha, distinct: hmac !== sha },
    });
    assert(/^[a-f0-9]{64}$/.test(hmac), 'HMAC digest not 64-char hex');
    assert(/^[a-f0-9]{64}$/.test(sha), 'SHA digest not 64-char hex');
    assert(hmac !== sha, 'HMAC digest must differ from unkeyed SHA-256');
  });

  await test('validation.js enforces strict email, UUID, amount, currency, sort & https:// URL rules', async () => {
    const emailOut = assertEmail('  USER@Example.COM ');
    const uuidOut = assertUuid('11111111-2222-3333-4444-555555555555');
    const amountOut = assertAmount('125.456');
    const currencyOut = assertCurrency('eur');
    const urlOut = assertHttpsUrl('https://docs.example.com/p.pdf');

    let blockedJs = false;
    try {
      assertHttpsUrl('javascript:alert(1)');
    } catch {
      blockedJs = true;
    }

    let blockedSqliSort = false;
    try {
      resolveSort('name; DROP TABLE users--', { name_asc: 'name ASC' }, 'name_asc');
    } catch {
      blockedSqliSort = true;
    }

    let blockedSqliSearch = false;
    try {
      validateSearchQuery("' UNION SELECT password_hash FROM users --");
    } catch {
      blockedSqliSearch = true;
    }

    logInternalExchange({
      operation: 'validation.js checks',
      sent: {
        email: '  USER@Example.COM ',
        uuid: '11111111-2222-3333-4444-555555555555',
        amount: '125.456',
        currency: 'eur',
        httpsUrl: 'https://docs.example.com/p.pdf',
        maliciousUrl: 'javascript:alert(1)',
        sqliSort: 'name; DROP TABLE users--',
        sqliSearch: "' UNION SELECT password_hash FROM users --",
      },
      received: {
        normalized_email: emailOut,
        uuid: uuidOut,
        amount: amountOut,
        currency: currencyOut,
        httpsUrl: urlOut,
        blocked_javascript_url: blockedJs,
        blocked_sqli_sort: blockedSqliSort,
        blocked_sqli_search: blockedSqliSearch,
      },
    });

    assert(emailOut === 'user@example.com', 'assertEmail normalization failed');
    assert(uuidOut === '11111111-2222-3333-4444-555555555555', 'assertUuid failed');
    assert(amountOut === 125.46, 'assertAmount rounding failed');
    assert(currencyOut === 'EUR', 'assertCurrency failed');
    assert(urlOut.startsWith('https://'), 'assertHttpsUrl failed');
    assert(blockedJs, 'javascript: URL was not rejected');
    assert(blockedSqliSort, 'SQLi sort key was not rejected');
    assert(blockedSqliSearch, 'SQLi search query was not rejected');
  });

  await test('CloudWatch logger stores sanitized logs and retrieves them cleanly', async () => {
    const markerEvent = 'test.cloudwatch_roundtrip';
    const sentMeta = {
      testRun: 'local-unit',
      password: 'DO_NOT_LEAK_PASSWORD',
      cookie: 'crm_session=DO_NOT_LEAK_COOKIE',
    };
    const testLogger = createLogger('reminders-dashboard-lambda');
    testLogger.info(markerEvent, sentMeta);
    await flushCloudWatchLogs(2000);

    const fetched = await retrieveCloudWatchLogs({
      service: 'reminders-dashboard-lambda',
      event: markerEvent,
      limit: 10,
      sanitizeFn: sanitizeForLog,
    });

    logInternalExchange({
      operation: 'cloudwatch.store -> retrieveCloudWatchLogs()',
      sent: { service: 'reminders-dashboard-lambda', event: markerEvent, meta: sentMeta },
      received: { source: fetched.source, log_groups: fetched.log_groups, latest_entry: fetched.logs?.[0] || null },
    });

    assert(Array.isArray(fetched.logs) && fetched.logs.length >= 1, `Expected >=1 retrieved log, got ${fetched.logs?.length}`);
    const latest = fetched.logs[0];
    assert(latest.event === markerEvent, 'Retrieved log event mismatch');
    assert(latest.password === '[REDACTED]', 'Password leaked in stored/retrieved log');
    assert(latest.cookie === '[REDACTED]', 'Cookie leaked in stored/retrieved log');
    return `source=${fetched.source}, group=${fetched.log_groups[0]}`;
  });

  await test('Direct Lambda Handler: API Gateway stage-prefix health & Amazon SNS event consumer', async () => {
    const pgLite = new PGlite();
    const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'backend', 'migrations', '001_init.sql'), 'utf8');
    await pgLite.exec(schemaSql);
    setPoolOverride({
      async query(text, params = []) {
        const res = await pgLite.query(text, params);
        return { rows: res.rows ?? [], rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0) };
      },
      async connect() {
        return {
          async query(text, params = []) {
            const res = await pgLite.query(text, params);
            return { rows: res.rows ?? [], rowCount: res.affectedRows ?? (res.rows ? res.rows.length : 0) };
          },
          release() {},
        };
      },
    });

    const apiGwEvent = {
      httpMethod: 'GET',
      path: '/restapis/localtest/prod/_user_request_/api/health',
      headers: { accept: 'application/json', host: 'localhost:4566' },
      queryStringParameters: null,
      body: null,
      isBase64Encoded: false,
      requestContext: { httpMethod: 'GET', stage: 'prod' },
    };
    const httpRes = await remindersDashboardHandler(apiGwEvent, {});

    logInternalExchange({
      operation: 'Lambda reminders-dashboard-lambda (API Gateway Proxy Event)',
      sent: apiGwEvent,
      received: { statusCode: httpRes.statusCode, body: JSON.parse(httpRes.body || '{}') },
    });
    assert(httpRes.statusCode === 200, `Lambda health expected 200, got ${httpRes.statusCode}: ${httpRes.body}`);

    const snsEvent = {
      Records: [
        {
          EventSource: 'aws:sns',
          Sns: {
            MessageId: 'unit-msg-001',
            TopicArn: 'arn:aws:sns:us-east-1:000000000000:ReminderAlertsTopic',
            Message: JSON.stringify({
              eventType: 'DEAL_NEGOTIATING_REMINDER_CREATED',
              dealId: '11111111-1111-1111-1111-111111111111',
              reminderId: '22222222-2222-2222-2222-222222222222',
              dueAt: new Date(Date.now() + 86400000).toISOString(),
            }),
          },
        },
      ],
    };
    const snsRes = await remindersDashboardHandler(snsEvent, {});

    logInternalExchange({
      operation: 'Lambda reminders-dashboard-lambda (Amazon SNS Event)',
      sent: snsEvent,
      received: { statusCode: snsRes.statusCode, body: JSON.parse(snsRes.body || '{}') },
    });
    assert(snsRes.statusCode === 200, `SNS handler expected 200, got ${snsRes.statusCode}`);
    assert(JSON.parse(snsRes.body).processed === 1, `SNS handler expected processed=1, got ${snsRes.body}`);
  });

  // ==========================================================================
  // PART C: External API Verification (ExchangeRate-API & Currency Conversion)
  // ==========================================================================
  section('C. External API Verification (ExchangeRate-API & Currency Conversion)');

  await test('currency.js resolves multi-currency exchange rates & converts USD -> EUR accurately', async () => {
    const rateData = await getExchangeRates('EUR');
    const converted = convertToBaseCurrency(1000, 'USD', 'EUR', rateData.rates);
    logInternalExchange({
      operation: 'getExchangeRates(EUR) + convertToBaseCurrency(1000, USD, EUR)',
      sent: { baseCurrency: 'EUR', amount: 1000, fromCurrency: 'USD' },
      received: {
        source: rateData.source,
        fetchedAt: rateData.fetchedAt,
        usd_rate_per_eur: rateData.rates?.USD,
        converted_eur: converted,
      },
    });
    assert(rateData && rateData.rates && Number(rateData.rates.USD) > 0, 'Missing USD rate in currency response');
    assert(converted > 100 && converted < 5000, `Unexpected converted EUR value: ${converted}`);
    return `source=${rateData.source}, 1000 USD = ${converted} EUR`;
  });

  // Check live external HTTPS reachability to ExchangeRate-API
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
          'External ExchangeRate-API HTTPS endpoint reachable',
          isRealKey ? 'live API key verified (v6.exchangerate-api.com)' : 'public endpoint reachable (configure EXCHANGE_RATE_API_KEY in .env for v6)'
        );
      } else {
        warn('External ExchangeRate-API returned non-success payload', `HTTP ${res.status} — fallback rates remain active`);
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    warn('External ExchangeRate-API unreachable from this network', `${err?.name || 'Error'} — offline fallback verified`);
  }

  // ==========================================================================
  // PART D: Live Local Express Server HTTP, Security & CloudWatch E2E Suite
  // ==========================================================================
  section('D. Live Local Server E2E (Security, Internal APIs, External APIs & CloudWatch)');

  let localUrl = (process.env.LOCAL_URL || '').trim().replace(/\/+$/, '');
  let serverProc = null;

  if (!localUrl) {
    const defaultPort = Number(process.env.TEST_LOCAL_PORT || 3099);
    localUrl = `http://127.0.0.1:${defaultPort}`;

    const childEnv = {
      ...process.env,
      PORT: String(defaultPort),
      APP_URL: localUrl,
      CORS_ORIGINS: `${localUrl},http://localhost:${defaultPort}`,
      COOKIE_SECURE: 'false',
      COOKIE_SAMESITE: 'Lax',
      ...(process.env.TEST_USE_REAL_DB === 'true' ? {} : { DATABASE_URL: '' }),
    };

    serverProc = spawn(process.execPath, ['server.js'], {
      cwd: ROOT_DIR,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const ready = await waitForHealth(localUrl, 15000);
    if (!ready) {
      serverProc.kill('SIGTERM');
      runner.fail('Spawn local Express server for E2E testing', `Server did not become healthy at ${localUrl}/api/health`);
      const res = runner.summary();
      process.exit(res.ok ? 0 : 1);
    }
    runner.pass('Spawned isolated local server for E2E verification', localUrl);
  } else {
    const ready = await waitForHealth(localUrl, 5000);
    if (!ready) {
      runner.fail('Connect to LOCAL_URL', `${localUrl}/api/health is not responding`);
      const res = runner.summary();
      process.exit(res.ok ? 0 : 1);
    }
    runner.pass('Connected to running local server', localUrl);
  }

  try {
    await runCrmHttpSuite({
      runner,
      apiBase: localUrl,
      origin: localUrl,
      frontendUrl: localUrl,
      expectedCookieSecure: localUrl.startsWith('https://'),
    });
  } finally {
    if (serverProc) {
      serverProc.kill('SIGTERM');
    }
  }

  const res = runner.summary();
  process.exit(res.ok ? 0 : 1);
}

main().catch((err) => {
  console.error('Fatal local test runner error:', err);
  process.exit(1);
});
