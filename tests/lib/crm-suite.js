// Shared End-to-End Security, Internal API, External API & CloudWatch Test Suite
// Outputs JSON Sent & JSON Received for every test and saves the full transcript to a .txt report file.
// Used by both tests/test-local.js and tests/test-deploy.js.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function formatPayloadForReport(value) {
  if (value === undefined) return 'null';
  if (value === null) return 'null';
  if (typeof value === 'string') {
    if (value.length > 2500) {
      return JSON.stringify({
        _truncated: true,
        length_bytes: value.length,
        preview: `${value.slice(0, 240)}...`,
      }, null, 2);
    }
    try {
      const parsed = JSON.parse(value);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return value;
    }
  }
  const str = JSON.stringify(value, null, 2);
  if (str.length > 4000) {
    return `${str.slice(0, 3800)}\n... [truncated, total ${str.length} chars]`;
  }
  return str;
}

function indentBlock(text, prefix = '      ') {
  return String(text)
    .split('\n')
    .map((line) => `${prefix}${line}`)
    .join('\n');
}

export function createTestRunner(title, { reportFile = null } = {}) {
  const results = [];
  const transcriptLines = [];
  let currentSection = '';
  let currentTestExchanges = [];

  function writeLine(line = '', isError = false) {
    transcriptLines.push(line);
    if (isError) {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  writeLine('==============================================================================');
  writeLine(`${title}`);
  writeLine(`Generated At: ${new Date().toISOString()}`);
  if (reportFile) {
    writeLine(`Report File : ${reportFile}`);
  }
  writeLine('==============================================================================');

  function section(name) {
    currentSection = name;
    writeLine('');
    writeLine(`==> ${name}`);
  }

  function logExchange({
    method = 'INTERNAL',
    url = '',
    requestHeaders = null,
    requestBody = null,
    status = null,
    responseBody = null,
  }) {
    const safeHeaders = requestHeaders ? { ...requestHeaders } : null;
    if (safeHeaders && safeHeaders.Cookie) {
      safeHeaders.Cookie = '[HttpOnly session cookie attached]';
    }
    currentTestExchanges.push({
      method,
      url,
      requestHeaders: safeHeaders,
      requestBody,
      status,
      responseBody,
    });
  }

  function logInternalExchange({ operation, sent, received }) {
    currentTestExchanges.push({
      method: 'INTERNAL',
      url: operation,
      requestHeaders: null,
      requestBody: sent,
      status: 'OK',
      responseBody: received,
    });
  }

  function flushExchanges() {
    if (currentTestExchanges.length === 0) return;
    for (let i = 0; i < currentTestExchanges.length; i += 1) {
      const ex = currentTestExchanges[i];
      const idxLabel = currentTestExchanges.length > 1 ? ` #${i + 1}` : '';
      writeLine(`    [Exchange${idxLabel}] ${ex.method} ${ex.url}${ex.status !== null ? ` -> HTTP ${ex.status}` : ''}`);
      writeLine('    JSON Sent:');
      writeLine(indentBlock(formatPayloadForReport(ex.requestBody)));
      writeLine('    JSON Received:');
      writeLine(indentBlock(formatPayloadForReport(ex.responseBody)));
    }
    currentTestExchanges = [];
  }

  function pass(name, detail = '') {
    results.push({ status: 'pass', section: currentSection, name, detail });
    writeLine(`  [PASS] ${name}${detail ? ` — ${detail}` : ''}`);
    flushExchanges();
  }

  function fail(name, detail = '') {
    results.push({ status: 'fail', section: currentSection, name, detail });
    writeLine(`  [FAIL] ${name}${detail ? ` — ${detail}` : ''}`, true);
    flushExchanges();
  }

  function warn(name, detail = '') {
    results.push({ status: 'warn', section: currentSection, name, detail });
    writeLine(`  [WARN] ${name}${detail ? ` — ${detail}` : ''}`);
    flushExchanges();
  }

  async function test(name, fn) {
    currentTestExchanges = [];
    try {
      const detail = await fn();
      pass(name, typeof detail === 'string' ? detail : '');
      return true;
    } catch (err) {
      fail(name, err?.message || String(err));
      return false;
    }
  }

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || 'Assertion failed');
    }
  }

  function writeReportToDisk() {
    if (!reportFile) return null;
    try {
      const dir = path.dirname(reportFile);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(reportFile, `${transcriptLines.join('\n')}\n`, 'utf8');
      return reportFile;
    } catch (err) {
      console.error(`  [WARN] Failed to write report file ${reportFile}: ${err?.message || err}`);
      return null;
    }
  }

  function summary(extraLines = []) {
    const passed = results.filter((r) => r.status === 'pass').length;
    const failed = results.filter((r) => r.status === 'fail').length;
    const warned = results.filter((r) => r.status === 'warn').length;
    writeLine('');
    writeLine('==============================================================================');
    writeLine(`${title}`);
    writeLine(`Summary: ${passed} passed, ${failed} failed, ${warned} warnings`);
    for (const extra of extraLines) {
      writeLine(extra);
    }
    if (reportFile) {
      writeLine(`Saved TXT Report: ${reportFile}`);
    }
    writeLine('==============================================================================');
    writeReportToDisk();
    return { passed, failed, warned, ok: failed === 0, reportFile };
  }

  return {
    section,
    pass,
    fail,
    warn,
    test,
    assert,
    logExchange,
    logInternalExchange,
    writeLine,
    summary,
  };
}

export class CookieJar {
  constructor() {
    this.cookies = new Map();
    this.lastSetCookieHeaders = [];
  }

  capture(response) {
    const setCookies =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : response.headers.get('set-cookie')
          ? [response.headers.get('set-cookie')]
          : [];

    this.lastSetCookieHeaders = setCookies;

    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0] || '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (!val || /max-age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  headerValue() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  get(name) {
    return this.cookies.get(name) || '';
  }

  clone() {
    const copy = new CookieJar();
    for (const [k, v] of this.cookies.entries()) {
      copy.cookies.set(k, v);
    }
    return copy;
  }
}

export function createApiClient({ apiBase, origin, runner = null, timeoutMs = 15000 }) {
  const cleanBase = apiBase.replace(/\/+$/, '');
  const cleanOrigin = origin.replace(/\/+$/, '');

  async function request(reqPath, options = {}) {
    const {
      method = 'GET',
      body = undefined,
      jar = null,
      headers = {},
      includeCsrf = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase()),
      rawBody = undefined,
      recordTranscript = true,
    } = options;

    const reqHeaders = {
      Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
    };

    if (includeCsrf) {
      reqHeaders.Origin = cleanOrigin;
      reqHeaders['X-Requested-With'] = 'Fetch';
      reqHeaders['Content-Type'] = 'application/json';
    }

    if (jar) {
      const cookieVal = jar.headerValue();
      if (cookieVal) {
        reqHeaders.Cookie = cookieVal;
      }
    }

    // Apply caller overrides (null deletes a header so security tests can omit CSRF headers)
    for (const [k, v] of Object.entries(headers)) {
      if (v === null || v === undefined) {
        delete reqHeaders[k];
      } else {
        reqHeaders[k] = v;
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const fullUrl = `${cleanBase}${reqPath}`;

    try {
      const payload =
        rawBody !== undefined
          ? rawBody
          : body !== undefined
            ? JSON.stringify(body)
            : undefined;

      const res = await fetch(fullUrl, {
        method,
        headers: reqHeaders,
        body: payload,
        signal: controller.signal,
      });

      if (jar) {
        jar.capture(res);
      }

      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }

      if (runner && recordTranscript) {
        const loggedSent = rawBody !== undefined ? rawBody : body !== undefined ? body : null;
        const loggedReceived = json !== null ? json : text ? { raw_text: text.slice(0, 500) } : null;
        runner.logExchange({
          method: method.toUpperCase(),
          url: reqPath,
          requestHeaders: reqHeaders,
          requestBody: loggedSent,
          status: res.status,
          responseBody: loggedReceived,
        });
      }

      return {
        status: res.status,
        headers: res.headers,
        text,
        json,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return { request, apiBase: cleanBase, origin: cleanOrigin };
}

/**
 * Runs the complete HTTP security, internal API, external API, RBAC, IDOR,
 * CRM workflow, and CloudWatch log retrieval test suite against any target.
 */
export async function runCrmHttpSuite({
  runner,
  apiBase,
  origin,
  frontendUrl = null,
  expectedCookieSecure = null,
  adminEmail = process.env.TEST_ADMIN_EMAIL || 'admin@freelancercrm.local',
  adminPassword = process.env.TEST_ADMIN_PASSWORD || process.env.SEED_DEMO_PASSWORD || 'DemoPass123!',
  adminBootstrapSecret = process.env.ADMIN_BOOTSTRAP_SECRET || '',
}) {
  const { section, test, assert, warn } = runner;
  const api = createApiClient({ apiBase, origin, runner });
  const runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  // ==========================================================================
  // 1. Health, Baseline Security Headers & Static Frontend Delivery
  // ==========================================================================
  section('1. Health, Security Headers & Frontend Delivery');

  const healthOk = await test('GET /api/health returns 200 with connected PostgreSQL DB', async () => {
    const res = await api.request('/api/health');
    assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text.slice(0, 200)}`);
    assert(res.json?.status === 'ok', `Unexpected status: ${res.text}`);
    assert(res.json?.database === 'connected', `Database not connected: ${res.text}`);
    return `latency ${res.json.latency_ms ?? '?'}ms`;
  });

  if (!healthOk) {
    throw new Error('Health check failed — aborting remaining HTTP tests.');
  }

  await test('API responses enforce security headers and hide X-Powered-By', async () => {
    const res = await api.request('/api/health');
    assert(res.headers.get('x-content-type-options') === 'nosniff', 'Missing X-Content-Type-Options: nosniff');
    assert((res.headers.get('cache-control') || '').includes('no-store'), 'Missing Cache-Control: no-store');
    assert(Boolean(res.headers.get('referrer-policy')), 'Missing Referrer-Policy header');
    assert(!res.headers.get('x-powered-by'), `X-Powered-By leaked: ${res.headers.get('x-powered-by')}`);
  });

  if (frontendUrl) {
    await test('Static frontend serves index.html, ES modules, and valid js/config.js', async () => {
      const cleanFront = frontendUrl.replace(/\/+$/, '');
      const indexRes = await fetch(`${cleanFront}/index.html`);
      assert(indexRes.status === 200, `index.html returned ${indexRes.status}`);
      const html = await indexRes.text();
      assert(html.includes('<title>'), 'index.html missing <title>');
      assert(!/<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?\S[\s\S]*?<\/script>/i.test(html), 'Inline <script> detected in index.html');

      const appJsRes = await fetch(`${cleanFront}/js/app.js`);
      assert(appJsRes.status === 200, `js/app.js returned ${appJsRes.status}`);
      const ct = (appJsRes.headers.get('content-type') || '').toLowerCase();
      assert(ct.includes('javascript') || ct.includes('ecmascript'), `Invalid JS MIME type: ${ct}`);

      const cfgRes = await fetch(`${cleanFront}/js/config.js`);
      assert(cfgRes.status === 200, `js/config.js returned ${cfgRes.status}`);
      const cfgText = await cfgRes.text();
      assert(cfgText.includes('API_BASE'), 'js/config.js missing API_BASE export');

      runner.logInternalExchange({
        operation: `GET ${cleanFront}/{index.html,js/app.js,js/config.js}`,
        sent: { frontendUrl: cleanFront },
        received: {
          index_status: indexRes.status,
          app_js_status: appJsRes.status,
          app_js_content_type: ct,
          config_js_preview: cfgText.trim(),
        },
      });
      return `${cleanFront}/index.html`;
    });
  }

  // ==========================================================================
  // 2. CORS Allowlist, CSRF Defense-in-Depth & Payload Size Limits
  // ==========================================================================
  section('2. CORS Allowlist, CSRF Defense-in-Depth & Payload Limits');

  await test('CORS preflight allows trusted Origin with credentials (never wildcard *)', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'OPTIONS',
      includeCsrf: false,
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, X-Requested-With, Accept',
      },
    });
    assert(res.status === 204 || res.status === 200, `Expected 204/200, got ${res.status}`);
    const allowOrigin = res.headers.get('access-control-allow-origin');
    assert(allowOrigin === origin, `Expected Allow-Origin=${origin}, got ${allowOrigin}`);
    assert(allowOrigin !== '*', 'Wildcard CORS (*) is forbidden');
    assert(res.headers.get('access-control-allow-credentials') === 'true', 'Missing Allow-Credentials: true');
  });

  await test('CORS preflight blocks untrusted Origin with 403', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'OPTIONS',
      includeCsrf: false,
      headers: {
        Origin: 'https://evil-attacker.invalid',
        'Access-Control-Request-Method': 'POST',
      },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
  });

  await test('CSRF guard blocks POST with untrusted Origin (403)', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'POST',
      headers: { Origin: 'https://evil-attacker.invalid' },
      body: { email: 'x@example.com', password: 'Password123!' },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(res.json?.error?.code === 'CSRF_ORIGIN_FORBIDDEN', `Unexpected error code: ${res.text}`);
  });

  await test('CSRF guard blocks POST missing X-Requested-With: Fetch (403)', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'POST',
      headers: { 'X-Requested-With': null },
      body: { email: 'x@example.com', password: 'Password123!' },
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(res.json?.error?.code === 'CSRF_HEADER_REQUIRED', `Unexpected error code: ${res.text}`);
  });

  await test('CSRF guard blocks POST with non-JSON Content-Type (403)', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      rawBody: 'email=test@example.com',
    });
    assert(res.status === 403, `Expected 403, got ${res.status}`);
    assert(res.json?.error?.code === 'CSRF_CONTENT_TYPE_INVALID', `Unexpected error code: ${res.text}`);
  });

  await test('Payload size limit rejects JSON > 100 KB (413)', async () => {
    const oversized = JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(115 * 1024) });
    const res = await api.request('/api/auth/login', {
      method: 'POST',
      rawBody: oversized,
    });
    assert(res.status === 413, `Expected 413, got ${res.status}`);
  });

  // ==========================================================================
  // 3. Authentication, HttpOnly Sessions, Revocation & Brute-Force Lockout
  // ==========================================================================
  section('3. Auth, HttpOnly Session Cookies, Revocation & Brute-Force Protection');

  await test('All protected endpoints reject unauthenticated requests with 401', async () => {
    const paths = [
      '/api/auth/me',
      '/api/clients',
      '/api/interactions',
      '/api/proposals',
      '/api/deals',
      '/api/reminders',
      '/api/dashboard',
      '/api/admin/users',
      '/api/admin/audit-events',
      '/api/admin/logs',
    ];
    for (const p of paths) {
      const res = await api.request(p);
      assert(res.status === 401, `Expected 401 on ${p}, got ${res.status}`);
    }
    return `${paths.length} routes verified`;
  });

  const userAEmail = `sec-a-${runId}@studio.dev`;
  const userAPass = 'StrongPassA123!';
  const userAJar = new CookieJar();
  let userAId = null;
  let initialTokenA = '';

  await test('POST /api/auth/register rejects weak password (<8 chars) with 400', async () => {
    const res = await api.request('/api/auth/register', {
      method: 'POST',
      body: { email: userAEmail, password: '123', full_name: 'Weak Pass' },
    });
    assert(res.status === 400, `Expected 400, got ${res.status}`);
  });

  await test('POST /api/auth/register issues HttpOnly SameSite cookie & hides password_hash', async () => {
    const res = await api.request('/api/auth/register', {
      method: 'POST',
      jar: userAJar,
      body: {
        email: userAEmail,
        password: userAPass,
        full_name: 'Security Tester Alpha',
        base_currency: 'EUR',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.text}`);
    assert(res.json?.user?.id, 'Missing user.id');
    assert(res.json?.user?.role === 'freelancer', `Expected freelancer role, got ${res.json?.user?.role}`);
    assert(!('password_hash' in (res.json?.user || {})), 'password_hash leaked in response');
    const cookieHeader = userAJar.lastSetCookieHeaders.join('; ');
    assert(/HttpOnly/i.test(cookieHeader), `Missing HttpOnly directive: ${cookieHeader}`);
    assert(/SameSite=(Lax|Strict|None)/i.test(cookieHeader), `Missing SameSite directive: ${cookieHeader}`);
    if (expectedCookieSecure === true) {
      assert(/;\s*Secure/i.test(cookieHeader), `Expected Secure cookie flag: ${cookieHeader}`);
    }
    initialTokenA = userAJar.get('crm_session');
    assert(initialTokenA.length >= 32, 'Session token missing or too short');
    userAId = res.json.user.id;
  });

  await test('Duplicate email registration blocked with 409', async () => {
    const res = await api.request('/api/auth/register', {
      method: 'POST',
      body: { email: userAEmail, password: userAPass, full_name: 'Duplicate User' },
    });
    assert(res.status === 409, `Expected 409, got ${res.status}`);
  });

  await test('GET /api/auth/me validates session cookie & returns profile', async () => {
    const res = await api.request('/api/auth/me', { jar: userAJar });
    assert(res.status === 200, `Expected 200, got ${res.status}`);
    assert(res.json?.user?.email === userAEmail, 'Profile email mismatch');
  });

  await test('POST /api/auth/logout revokes session in DB so replayed cookie fails (401)', async () => {
    const stolenJar = userAJar.clone();
    const logoutRes = await api.request('/api/auth/logout', { method: 'POST', jar: userAJar, body: {} });
    assert(logoutRes.status === 200, `Logout expected 200, got ${logoutRes.status}`);

    const replayRes = await api.request('/api/auth/me', { jar: stolenJar });
    assert(replayRes.status === 401, `Replayed revoked cookie must return 401, got ${replayRes.status}`);
  });

  await test('POST /api/auth/login rotates session token on re-authentication', async () => {
    const res = await api.request('/api/auth/login', {
      method: 'POST',
      jar: userAJar,
      body: { email: userAEmail, password: userAPass },
    });
    assert(res.status === 200, `Login expected 200, got ${res.status}`);
    const newToken = userAJar.get('crm_session');
    assert(newToken.length >= 32 && newToken !== initialTokenA, 'Session token did not rotate on login');
  });

  await test('DB-backed brute-force throttling locks out after 5 failed logins (429)', async () => {
    const victimEmail = `lockout-${runId}@studio.dev`;
    for (let i = 1; i <= 5; i += 1) {
      const attempt = await api.request('/api/auth/login', {
        method: 'POST',
        body: { email: victimEmail, password: 'WrongPassword123!' },
      });
      assert(attempt.status === 401, `Attempt ${i} expected 401, got ${attempt.status}`);
    }
    const sixth = await api.request('/api/auth/login', {
      method: 'POST',
      body: { email: victimEmail, password: 'WrongPassword123!' },
    });
    assert(sixth.status === 429, `6th attempt expected 429, got ${sixth.status}`);
    assert(sixth.json?.error?.code === 'TOO_MANY_REQUESTS', `Unexpected error: ${sixth.text}`);
  });

  // ==========================================================================
  // 4. CRM Business Workflows, Cross-Lambda Integration & External Currency API
  // ==========================================================================
  section('4. CRM Workflows, Cross-Lambda Integration & External Currency API');

  let clientAId = null;
  let dealAId = null;
  let autoReminderId = null;

  await test('clients-auth: POST /api/clients creates a lead (201)', async () => {
    const res = await api.request('/api/clients', {
      method: 'POST',
      jar: userAJar,
      body: {
        name: 'Northwind Cloud Lead',
        company: 'Northwind Labs',
        email: 'cto@northwind.example',
        type: 'lead',
        notes: 'Interested in serverless migration',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.text}`);
    clientAId = res.json?.client?.id;
    assert(Boolean(clientAId), 'Missing client.id');
  });

  await test('clients-auth: POST /api/interactions logs timeline entry (201)', async () => {
    const res = await api.request('/api/interactions', {
      method: 'POST',
      jar: userAJar,
      body: {
        client_id: clientAId,
        type: 'call',
        summary: 'Discovery architecture review call',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.text}`);
    assert(Boolean(res.json?.interaction?.id), 'Missing interaction.id');
  });

  await test('clients-auth: POST /api/proposals blocks javascript:, http://, data: URLs & allows https://', async () => {
    for (const badUrl of [
      'javascript:alert(1)',
      'http://insecure.example.com/proposal.pdf',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      const badRes = await api.request('/api/proposals', {
        method: 'POST',
        jar: userAJar,
        body: {
          client_id: clientAId,
          title: 'Malicious Proposal',
          document_url: badUrl,
          amount: 1000,
          currency: 'USD',
        },
      });
      assert(badRes.status === 400, `URL ${badUrl} expected 400, got ${badRes.status}`);
    }

    const goodRes = await api.request('/api/proposals', {
      method: 'POST',
      jar: userAJar,
      body: {
        client_id: clientAId,
        title: 'Cloud Migration Scope v1',
        document_url: 'https://docs.example.com/proposals/cloud-migration-v1.pdf',
        amount: 4800,
        currency: 'USD',
      },
    });
    assert(goodRes.status === 201, `Valid https:// proposal expected 201, got ${goodRes.status}: ${goodRes.text}`);
  });

  await test('pipeline: POST /api/deals creates multi-currency deal in USD (201)', async () => {
    const res = await api.request('/api/deals', {
      method: 'POST',
      jar: userAJar,
      body: {
        client_id: clientAId,
        title: 'Serverless CRM Buildout',
        amount: 5000,
        currency: 'USD',
        stage: 'New',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}: ${res.text}`);
    dealAId = res.json?.deal?.id;
    assert(Boolean(dealAId), 'Missing deal.id');
  });

  await test('pipeline: PATCH /api/deals/:id/stage (New -> Negotiating) creates 3-day reminder & triggers SNS', async () => {
    const res = await api.request(`/api/deals/${dealAId}/stage`, {
      method: 'PATCH',
      jar: userAJar,
      body: { expected_from_stage: 'New', to_stage: 'Negotiating' },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text}`);
    assert(res.json?.deal?.stage === 'Negotiating', 'Deal stage did not update to Negotiating');
    const createdReminder = res.json?.triggers?.auto_reminder || res.json?.auto_reminder;
    assert(Boolean(createdReminder?.id), `Auto-created 3-day reminder missing: ${res.text}`);
    autoReminderId = createdReminder.id;
  });

  await test('pipeline: Optimistic concurrency blocks stale expected_from_stage with 409', async () => {
    const res = await api.request(`/api/deals/${dealAId}/stage`, {
      method: 'PATCH',
      jar: userAJar,
      body: { expected_from_stage: 'New', to_stage: 'Won' },
    });
    assert(res.status === 409, `Expected 409, got ${res.status}: ${res.text}`);
  });

  await test('pipeline: PATCH /api/deals/:id/stage (Negotiating -> Won) auto-converts lead to client', async () => {
    const res = await api.request(`/api/deals/${dealAId}/stage`, {
      method: 'PATCH',
      jar: userAJar,
      body: { expected_from_stage: 'Negotiating', to_stage: 'Won' },
    });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text}`);
    assert(res.json?.deal?.stage === 'Won', 'Deal stage not Won');

    const clientRes = await api.request(`/api/clients/${clientAId}`, { jar: userAJar });
    assert(clientRes.status === 200, `Fetch client expected 200, got ${clientRes.status}`);
    assert(clientRes.json?.client?.type === 'client', `Lead did not auto-convert to client (got ${clientRes.json?.client?.type})`);
  });

  await test('reminders-dashboard: GET /api/reminders lists auto-reminder & completing it logs timeline entry', async () => {
    const listRes = await api.request('/api/reminders', { jar: userAJar });
    assert(listRes.status === 200, `Expected 200, got ${listRes.status}`);
    const found = (listRes.json?.reminders || []).find((r) => r.id === autoReminderId);
    assert(Boolean(found), 'Auto-created reminder not found in GET /api/reminders');

    const compRes = await api.request(`/api/reminders/${autoReminderId}/status`, {
      method: 'PATCH',
      jar: userAJar,
      body: { status: 'completed' },
    });
    assert(compRes.status === 200, `Expected 200, got ${compRes.status}: ${compRes.text}`);
    assert(compRes.json?.reminder?.status === 'completed', 'Reminder status not completed');
    assert(Boolean(compRes.json?.logged_interaction?.id), 'Completing reminder did not log interaction');
  });

  await test('reminders-dashboard: GET /api/dashboard computes EUR KPIs via ExchangeRate-API / DynamoDB cache', async () => {
    const res = await api.request('/api/dashboard', { jar: userAJar });
    assert(res.status === 200, `Expected 200, got ${res.status}: ${res.text}`);
    const dash = res.json?.dashboard;
    assert(dash?.base_currency === 'EUR', `Expected base_currency=EUR, got ${dash?.base_currency}`);
    assert(dash?.metrics?.won_deals_count >= 1, 'Expected won_deals_count >= 1');
    assert(dash?.metrics?.won_revenue_value > 0, 'Expected positive EUR won_revenue_value');
    return `source=${dash.currency_source}, won_revenue=${dash.metrics.won_revenue_value} EUR`;
  });

  // ==========================================================================
  // 5. Multi-Tenant IDOR Isolation, Input Validation & SQL Injection Defense
  // ==========================================================================
  section('5. Multi-Tenant IDOR Isolation, RBAC & SQLi Defense');

  const userBEmail = `sec-b-${runId}@studio.dev`;
  const userBPass = 'StrongPassB123!';
  const userBJar = new CookieJar();
  let userBId = null;

  await test('Register second freelancer (Tenant B) for cross-tenant isolation testing', async () => {
    const res = await api.request('/api/auth/register', {
      method: 'POST',
      jar: userBJar,
      body: {
        email: userBEmail,
        password: userBPass,
        full_name: 'Security Tester Beta',
        base_currency: 'USD',
      },
    });
    assert(res.status === 201, `Expected 201, got ${res.status}`);
    userBId = res.json?.user?.id;
  });

  await test('IDOR protection: Tenant B cannot read, mutate, or delete Tenant A records', async () => {
    const getClient = await api.request(`/api/clients/${clientAId}`, { jar: userBJar });
    assert(getClient.status === 404, `Tenant B GET client expected 404, got ${getClient.status}`);

    const patchClient = await api.request(`/api/clients/${clientAId}`, {
      method: 'PATCH',
      jar: userBJar,
      body: { name: 'Hacked Name' },
    });
    assert(patchClient.status === 404, `Tenant B PATCH client expected 404, got ${patchClient.status}`);

    const delClient = await api.request(`/api/clients/${clientAId}`, { method: 'DELETE', jar: userBJar });
    assert(delClient.status === 404, `Tenant B DELETE client expected 404, got ${delClient.status}`);

    const getDeal = await api.request(`/api/deals/${dealAId}`, { jar: userBJar });
    assert(getDeal.status === 404, `Tenant B GET deal expected 404, got ${getDeal.status}`);

    const stageDeal = await api.request(`/api/deals/${dealAId}/stage`, {
      method: 'PATCH',
      jar: userBJar,
      body: { expected_from_stage: 'Won', to_stage: 'Lost' },
    });
    assert(stageDeal.status === 404, `Tenant B stage transition expected 404, got ${stageDeal.status}`);

    const delReminder = await api.request(`/api/reminders/${autoReminderId}`, { method: 'DELETE', jar: userBJar });
    assert(delReminder.status === 404, `Tenant B DELETE reminder expected 404, got ${delReminder.status}`);

    const listClients = await api.request('/api/clients', { jar: userBJar });
    assert(listClients.status === 200 && listClients.json.clients.length === 0, 'Tenant A client leaked into Tenant B list');
  });

  await test('RBAC: Freelancer receives 403 on all Admin governance & CloudWatch log endpoints', async () => {
    for (const p of ['/api/admin/users', '/api/admin/audit-events', '/api/admin/logs']) {
      const res = await api.request(p, { jar: userAJar });
      assert(res.status === 403, `Freelancer GET ${p} expected 403, got ${res.status}`);
    }
  });

  await test('SQLi & validation guards reject malicious sort/search/UUID parameters (400)', async () => {
    const badSort = await api.request('/api/clients?sort=name;DROP%20TABLE%20users--', { jar: userAJar });
    assert(badSort.status === 400, `SQLi sort expected 400, got ${badSort.status}`);

    const badSearch = await api.request("/api/clients?search=' OR 1=1 --", { jar: userAJar });
    assert(badSearch.status === 400, `SQLi search expected 400, got ${badSearch.status}`);

    const badUuid = await api.request('/api/clients/not-a-valid-uuid', { jar: userAJar });
    assert(badUuid.status === 400, `Invalid UUID expected 400, got ${badUuid.status}`);

    // Parameterized storage test: SQL-like literal in client name must be stored safely as plain text
    const literalName = "O'Reilly & Sons (1=1)";
    const createRes = await api.request('/api/clients', {
      method: 'POST',
      jar: userBJar,
      body: { name: literalName, type: 'lead' },
    });
    assert(createRes.status === 201, `Parameterized insert expected 201, got ${createRes.status}`);
    assert(createRes.json?.client?.name === literalName, 'Stored name mutated unexpectedly');
  });

  // ==========================================================================
  // 6. Admin RBAC Separation, Audit Trail & CloudWatch Logs Retrieval
  // ==========================================================================
  section('6. Admin RBAC, Governance, Audit Trail & CloudWatch Logs Retrieval');

  const adminJar = new CookieJar();
  let adminUserId = null;

  const bootstrapStatusRes = await api.request('/api/auth/bootstrap-status', { recordTranscript: false });
  const needsBootstrap = Boolean(bootstrapStatusRes.json?.needs_admin_bootstrap);

  let adminReady = false;
  if (needsBootstrap) {
    adminReady = await test('POST /api/auth/bootstrap-admin creates initial admin account', async () => {
      const payload = {
        email: adminEmail,
        password: adminPassword,
        full_name: 'Platform Security Admin',
      };
      if (adminBootstrapSecret) {
        payload.bootstrap_secret = adminBootstrapSecret;
      }
      const res = await api.request('/api/auth/bootstrap-admin', {
        method: 'POST',
        jar: adminJar,
        body: payload,
      });
      assert(res.status === 201, `Bootstrap expected 201, got ${res.status}: ${res.text}`);
      adminUserId = res.json?.user?.id;
      assert(res.json?.user?.role === 'admin', 'Bootstrapped user is not admin');
    });
  } else {
    const candidateAdmins = [{ email: adminEmail, password: adminPassword }];
    if (!process.env.TEST_ADMIN_EMAIL) {
      for (const fallback of [
        { email: 'admin@freelancercrm.local', password: process.env.SEED_DEMO_PASSWORD || 'DemoPass123!' },
        { email: 'admin@studio.dev', password: 'AdminPass123!' },
      ]) {
        if (!candidateAdmins.some((c) => c.email === fallback.email)) {
          candidateAdmins.push(fallback);
        }
      }
    }

    adminReady = await test('POST /api/auth/login authenticates admin account', async () => {
      let lastStatus = 0;
      let loggedEmail = adminEmail;
      for (const creds of candidateAdmins) {
        const res = await api.request('/api/auth/login', {
          method: 'POST',
          jar: adminJar,
          body: { email: creds.email, password: creds.password },
        });
        lastStatus = res.status;
        if (res.status === 200 && res.json?.user?.role === 'admin') {
          adminUserId = res.json.user.id;
          loggedEmail = creds.email;
          return loggedEmail;
        }
      }
      throw new Error(
        `Admin login failed (HTTP ${lastStatus}). Set TEST_ADMIN_EMAIL and TEST_ADMIN_PASSWORD in .env (or run: npm run seed).`
      );
    });
  }

  if (adminReady) {
    await test('RBAC separation of duties: Admin receives 403 on all freelancer CRM routes', async () => {
      for (const p of ['/api/clients', '/api/deals', '/api/reminders', '/api/dashboard', '/api/interactions', '/api/proposals']) {
        const res = await api.request(p, { jar: adminJar });
        assert(res.status === 403, `Admin GET ${p} expected 403, got ${res.status}`);
      }
    });

    await test('Admin governance: self-suspension and self-deletion are blocked (409)', async () => {
      const selfSuspend = await api.request(`/api/admin/users/${adminUserId}/status`, {
        method: 'PATCH',
        jar: adminJar,
        body: { status: 'suspended' },
      });
      assert(selfSuspend.status === 409, `Self-suspend expected 409, got ${selfSuspend.status}`);

      const selfDelete = await api.request(`/api/admin/users/${adminUserId}`, {
        method: 'DELETE',
        jar: adminJar,
      });
      assert(selfDelete.status === 409, `Self-delete expected 409, got ${selfDelete.status}`);
    });

    await test('Admin suspend revokes active sessions (401), blocks re-login (403) & reactivate restores access (200)', async () => {
      const suspRes = await api.request(`/api/admin/users/${userBId}/status`, {
        method: 'PATCH',
        jar: adminJar,
        body: { status: 'suspended' },
      });
      assert(suspRes.status === 200, `Suspend expected 200, got ${suspRes.status}`);

      const revokedMe = await api.request('/api/auth/me', { jar: userBJar });
      assert(
        revokedMe.status === 401 || revokedMe.status === 403,
        `Suspended user existing cookie expected 401/403, got ${revokedMe.status}`
      );

      const suspendedLogin = await api.request('/api/auth/login', {
        method: 'POST',
        body: { email: userBEmail, password: userBPass },
      });
      assert(suspendedLogin.status === 403, `Suspended user login expected 403, got ${suspendedLogin.status}`);

      const reactRes = await api.request(`/api/admin/users/${userBId}/status`, {
        method: 'PATCH',
        jar: adminJar,
        body: { status: 'active' },
      });
      assert(reactRes.status === 200, `Reactivate expected 200, got ${reactRes.status}`);

      const restoredLogin = await api.request('/api/auth/login', {
        method: 'POST',
        jar: userBJar,
        body: { email: userBEmail, password: userBPass },
      });
      assert(restoredLogin.status === 200, `Reactivated user login expected 200, got ${restoredLogin.status}`);

      const restoredMe = await api.request('/api/auth/me', { jar: userBJar });
      assert(restoredMe.status === 200, `Reactivated user /me expected 200, got ${restoredMe.status}`);
    });

    await test('Admin GET /api/admin/audit-events returns append-only security audit trail', async () => {
      const res = await api.request('/api/admin/audit-events?limit=25', { jar: adminJar });
      assert(res.status === 200, `Expected 200, got ${res.status}`);
      assert(Array.isArray(res.json?.audit_events) && res.json.audit_events.length > 0, 'Audit events empty');
      return `${res.json.audit_events.length} events retrieved`;
    });

    await test('Admin GET /api/admin/logs retrieves sanitized CloudWatch logs & validates filters', async () => {
      const badSvc = await api.request('/api/admin/logs?service=invalid-svc', { jar: adminJar });
      assert(badSvc.status === 400, `Invalid service filter expected 400, got ${badSvc.status}`);

      const badLevel = await api.request('/api/admin/logs?level=debug', { jar: adminJar });
      assert(badLevel.status === 400, `Invalid level filter expected 400, got ${badLevel.status}`);

      const res = await api.request('/api/admin/logs?limit=30', { jar: adminJar });
      assert(res.status === 200, `GET /api/admin/logs expected 200, got ${res.status}: ${res.text}`);
      assert(Array.isArray(res.json?.logs), 'logs array missing');
      assert(Array.isArray(res.json?.log_groups) && res.json.log_groups.length > 0, 'log_groups missing');

      const serialized = JSON.stringify(res.json.logs);
      assert(!serialized.includes(userAPass), 'Plaintext user password leaked into logs!');
      assert(!serialized.includes(userBPass), 'Plaintext user B password leaked into logs!');
      assert(!serialized.includes(initialTokenA), 'Raw session token leaked into logs!');
      return `source=${res.json.source}, count=${res.json.count}`;
    });

    // Clean up throwaway test freelancer accounts via Admin API
    await test('Cleanup: remove throwaway test accounts and revoke admin test session', async () => {
      if (userAId) {
        const delA = await api.request(`/api/admin/users/${userAId}`, { method: 'DELETE', jar: adminJar });
        assert(delA.status === 200, `Delete User A expected 200, got ${delA.status}`);
      }
      if (userBId) {
        const delB = await api.request(`/api/admin/users/${userBId}`, { method: 'DELETE', jar: adminJar });
        assert(delB.status === 200, `Delete User B expected 200, got ${delB.status}`);
      }
      const out = await api.request('/api/auth/logout', { method: 'POST', jar: adminJar, body: {} });
      assert(out.status === 200, `Admin logout expected 200, got ${out.status}`);
    });
  } else {
    warn('Admin governance & CloudWatch HTTP log tests skipped', 'Could not authenticate admin account');
    await api.request('/api/auth/logout', { method: 'POST', jar: userAJar, body: {}, recordTranscript: false }).catch(() => {});
    await api.request('/api/auth/logout', { method: 'POST', jar: userBJar, body: {}, recordTranscript: false }).catch(() => {});
  }
}
