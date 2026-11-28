# Freelancer CRM — Cloud-Native Serverless Monorepo

Production-structured **Cloud Computing & Cloud Security** project implementing a multi-tenant **CRM for Freelancers** with 3 independent MVC AWS Lambda microservices, Neon PostgreSQL (TLS), Amazon DynamoDB currency caching, Amazon SNS alerts, **Amazon CloudWatch Logs** centralized log storage & admin retrieval, AWS Secrets Manager, and a pure HTML5/CSS3/Vanilla ES6+ frontend hosted on Amazon S3 via **Floci**.

---

## Architecture & Directory Layout

```text
  [ Amazon S3 Static Frontend (HTML5 / CSS3 / Vanilla ES6+) ]
                             │  (HTTPS/CORS + HttpOnly Cookie + CSRF Headers)
                             ▼
                  [ Amazon API Gateway ]
          ┌──────────────────┼──────────────────┐
          ▼                  ▼                  ▼
  pipeline-lambda   clients-auth-lambda   reminders-dashboard-lambda
  (/api/deals/*)    (/api/auth,clients,   (/api/reminders,dashboard,
                     interactions,         health + SNS Consumer)
                     proposals,admin/*)
          │                  │                  │
          ├──► Neon PostgreSQL (TLS sslmode=require, Parameterized SQL)
          ├──► Amazon DynamoDB (ExchangeRatesCache, 24h TTL) ◄──► ExchangeRate-API
          ├──► AWS Secrets Manager (EXCHANGE_RATE_API_KEY, SESSION_SECRET)
          ├──► Amazon SNS (ReminderAlertsTopic ──► reminders-dashboard-lambda)
          └──► Amazon CloudWatch Logs (/aws/lambda/* — Store via PutLogEvents,
                                       Retrieve via Admin GET /api/admin/logs)
```

```text
.
├── .env.example                                  # Placeholder environment configuration
├── .gitignore
├── docker-compose.yml                            # Floci AWS emulator (S3, APIGW, Lambda, DynamoDB, IAM, Secrets, SNS, CloudWatch)
├── setup-floci.sh                                # AWS CLI provisioning script for all Floci services & 3 Lambdas
├── server.js                                     # Local API Gateway + static /frontend gateway (Pure Node.js ESM, port 3000)
├── backend/
│   ├── package.json                              # Standalone Lambda runtime dependencies
│   ├── migrations/
│   │   ├── 001_init.sql                          # 10 Neon PostgreSQL tables with FKs, checks, and indexes
│   │   └── seed.js                               # Idempotent demo/test dataset seeder (npm run seed)
│   ├── shared/                                   # Layered shared infrastructure
│   │   ├── config/
│   │   │   ├── db.js                             # Neon PostgreSQL TLS pool (sslmode=require) & ACID transactions
│   │   │   ├── env.js                            # Placeholder-safe environment parser
│   │   │   └── secrets.js                        # AWS Secrets Manager loader (EXCHANGE_RATE_API_KEY + SESSION_SECRET)
│   │   ├── middleware/
│   │   │   ├── auth.middleware.js                # HMAC-SHA256 PG sessions & HttpOnly cookie helpers
│   │   │   ├── csrf.middleware.js                # Strict Origin allowlist + X-Requested-With: Fetch + JSON guard
│   │   │   ├── rbac.middleware.js                # Freelancer vs. Admin separation (403)
│   │   │   └── error.middleware.js               # Standardized { error: { code, message } } handler
│   │   └── utils/
│   │       ├── appFactory.js                     # Stage-prefix normalization, 100 KB limit, CORS, CSRF, CloudWatch logs
│   │       ├── audit.js                          # PII-free audit_events writer + CloudWatch mirror
│   │       ├── cloudwatch.js                     # AWS CloudWatch Logs PutLogEvents storage & FilterLogEvents/GetLogEvents retrieval
│   │       ├── currency.js                       # ExchangeRate-API (5s timeout) + 24h DynamoDB TTL cache
│   │       ├── logger.js                         # Redacted structured JSON logger backed by CloudWatch Logs
│   │       └── validation.js                     # Allowlisted SQL sorts, https:// URL validator, SQLi guards
│   └── lambdas/
│       ├── pipeline/                             # Microservice 1: Lead & Deal Pipeline (MVC)
│       │   ├── index.js                          # serverless-http handler + CloudWatch flush
│       │   ├── routes/deals.routes.js            # Thin router
│       │   ├── controllers/deals.controller.js   # Validation, triggers, SNS publish
│       │   └── models/deals.model.js             # Parameterized SQL & ACID stage transitions
│       ├── clients-auth/                         # Microservice 2: Auth, Clients, Timeline, Proposals & Admin (MVC)
│       │   ├── index.js                          # serverless-http handler + CloudWatch flush
│       │   ├── routes/{auth,clients,admin}.routes.js
│       │   ├── controllers/{auth,clients,admin}.controller.js  # Includes GET /api/admin/logs (CloudWatch retrieval)
│       │   └── models/{auth,clients,admin}.model.js
│       └── reminders-dashboard/                  # Microservice 3: Reminders, Analytics, Health & SNS Consumer (MVC)
│           ├── index.js                          # Dual API Gateway HTTP + Amazon SNS handler + CloudWatch flush
│           ├── routes/{reminders,dashboard}.routes.js
│           ├── controllers/{reminders,dashboard}.controller.js
│           └── models/{reminders,dashboard}.model.js
├── frontend/                                     # Static S3 Vanilla HTML5 / CSS3 / ES6+ SPA (Zero innerHTML)
│   ├── index.html                                # Includes Admin CloudWatch Logs viewer
│   ├── css/styles.css
│   └── js/{config,api,auth,clients,pipeline,reminders,app}.js
└── tests/
    ├── lib/crm-suite.js                          # Shared security, internal API, external API & CloudWatch HTTP suite
    ├── test-local.js                             # Full local test suite (npm run test:local)
    ├── test-deploy.js                            # Full Floci / remote cloud deployment test suite (npm run test:deploy)
    ├── verify-floci.sh                           # Shell wrapper delegating to tests/test-deploy.js
    └── freelancer-crm.postman_collection.json    # Functional CRUD + 8 automated security tests
```

---

## Step-by-Step Local Deployment on Floci (AWS Emulator)

Follow these steps to provision and run the entire AWS serverless stack locally using **Floci** (`http://localhost:4566`) and **Neon PostgreSQL**.

### Prerequisites
- **Docker** & **Docker Compose** (running locally with Docker socket access for Lambda containers)
- **Node.js 20+** and **npm**
- **AWS CLI v2** (`aws --version`)
- **`zip`** and **`curl`** CLI utilities
- **`psql`** (PostgreSQL client) and a **Neon PostgreSQL** connection string (`?sslmode=require`)
- An **ExchangeRate-API** key (free tier from `https://www.exchangerate-api.com/`)

---

### Step 1: Configure Environment Variables
Copy the placeholder file to `.env`:
```bash
cp .env.example .env
```

Edit `.env` and fill in the required values for Floci + Neon:
```dotenv
# Neon PostgreSQL (TLS required)
DATABASE_URL="postgresql://<user>:<password>@<neon-host>.neon.tech/neondb?sslmode=require"

# External Currency API Key (uploaded into Floci Secrets Manager by setup-floci.sh)
EXCHANGE_RATE_API_KEY="<your-exchangerate-api-key>"

# Floci Local AWS Credentials & Endpoint
AWS_REGION="us-east-1"
AWS_ACCESS_KEY_ID="test"
AWS_SECRET_ACCESS_KEY="test"
AWS_ENDPOINT_URL="http://localhost:4566"

# CORS Allowlist (include the S3 static site origin on localhost:4566)
CORS_ORIGINS="http://localhost:3000,http://localhost:4566,http://freelancer-crm-frontend.s3-website.us-east-1.localhost.floci.local:4566"

# Optional: Set COOKIE_SECURE="false" ONLY if testing over plain HTTP on non-localhost hosts
COOKIE_SECURE="true"
COOKIE_SAMESITE="Lax"

# Optional: Protect one-time initial admin creation
ADMIN_BOOTSTRAP_SECRET="<strong-random-bootstrap-secret>"
```

---

### Step 2: Apply the Neon PostgreSQL Schema
Run the initial migration to create all 10 tables, foreign keys, check constraints, and indexes:
```bash
source .env
psql "$DATABASE_URL" -f backend/migrations/001_init.sql
```

Verify the tables were created:
```bash
psql "$DATABASE_URL" -c "\dt"
```

---

### Step 3: Start Floci via Docker Compose
Launch the Floci emulator container on port `4566`:
```bash
docker compose up -d
```

Confirm Floci is healthy and responding:
```bash
docker compose ps
curl -i http://localhost:4566/_floci/health || curl -i http://localhost:4566/
```

---

### Step 4: Install Backend Dependencies & Provision Floci Resources
Install the standalone Lambda dependencies and execute `setup-floci.sh`:
```bash
(cd backend && npm install --omit=dev)
chmod +x setup-floci.sh
./setup-floci.sh
```

`setup-floci.sh` automatically provisions all 7 infrastructure layers on Floci:
1. **Amazon S3:** Creates `freelancer-crm-frontend`, enables static website hosting, applies a public-read policy, and uploads `/frontend` with explicit MIME types.
2. **Amazon DynamoDB:** Creates `ExchangeRatesCache` (`base_currency` partition key) and enables 24-hour TTL on `expires_at`.
3. **Amazon SNS & CloudWatch Logs:** Creates `ReminderAlertsTopic` and provisions CloudWatch Log Groups under `/aws/lambda/*`.
4. **AWS Secrets Manager:** Stores `EXCHANGE_RATE_API_KEY` and `SESSION_SECRET`.
5. **AWS IAM:** Creates least-privilege execution roles for `pipeline-lambda`, `clients-auth-lambda` (including read access to `/aws/lambda/*` CloudWatch Logs for Admin retrieval), and `reminders-dashboard-lambda`.
6. **AWS Lambda:** Packages and deploys all 3 independent Node.js 20 MVC Lambda microservices and subscribes `reminders-dashboard-lambda` to `ReminderAlertsTopic`.
7. **Amazon API Gateway:** Creates `freelancer-crm-api`, wires `/api/*` proxy routes to the 3 Lambdas, and deploys stage `prod`.

When finished, the script prints both local endpoints:
- **API Gateway Base URL:** `http://localhost:4566/restapis/<API_ID>/prod/_user_request_`
- **S3 Frontend URL:** `http://localhost:4566/freelancer-crm-frontend/index.html`

> **Linux Docker Networking Note:** Inside `setup-floci.sh`, Lambda containers reach Floci using `LAMBDA_AWS_ENDPOINT=http://host.docker.internal:4566`. On Linux hosts without `host.docker.internal`, pass your Docker bridge IP when running the script:
> ```bash
> LAMBDA_AWS_ENDPOINT="http://172.17.0.1:4566" ./setup-floci.sh
> ```

---

### Step 5: Seed Demo Data & Verify Provisioned Floci Services
Seed realistic demo accounts, clients, deals, proposals, and reminders (idempotent):
```bash
npm run seed
```

Run the automated Floci / deployment test suite (checks all AWS services including **CloudWatch Logs store & retrieve**, S3 ES module MIME types, injected `js/config.js` API Gateway URL, CORS, CSRF, brute-force `429`, IDOR isolation, RBAC, optimistic concurrency `409`, and external ExchangeRate-API):
```bash
npm run test:deploy
# or via bash wrapper:
./tests/verify-floci.sh
```

Or inspect individual Floci services manually:
```bash
# List deployed Lambdas & CloudWatch Log Groups
aws --endpoint-url=http://localhost:4566 lambda list-functions --query 'Functions[].FunctionName'
aws --endpoint-url=http://localhost:4566 logs describe-log-groups --query 'logGroups[].logGroupName'

# Inspect DynamoDB table & TTL
aws --endpoint-url=http://localhost:4566 dynamodb describe-table --table-name ExchangeRatesCache --query 'Table.TableStatus'

# Verify SNS topic, Lambda subscription & Secrets Manager entries
aws --endpoint-url=http://localhost:4566 sns list-topics
aws --endpoint-url=http://localhost:4566 secretsmanager list-secrets --query 'SecretList[].Name'

# Test API Gateway health endpoint (replace <API_ID> with the ID printed by setup-floci.sh)
curl -i "http://localhost:4566/restapis/<API_ID>/prod/_user_request_/api/health"
```

---

### Step 6: Run Automated Local, Deployed & Postman Tests
```bash
# Full local test suite (static security audit, internal unit/Lambda/CloudWatch tests, external APIs & E2E HTTP)
npm run test:local

# Full Floci / remote deployment test suite
npm run test:deploy

# Remote AWS / Cloud URL mode
DEPLOY_API_URL="https://your-api-url" DEPLOY_FRONTEND_URL="https://your-frontend-url" npm run test:deploy
```

Or import `tests/freelancer-crm.postman_collection.json` into Postman / Newman:
```bash
npx newman run tests/freelancer-crm.postman_collection.json \
  --env-var baseUrl="http://localhost:4566/restapis/<API_ID>/prod/_user_request_" \
  --env-var allowedOrigin="http://localhost:4566"
```

---

### Step 7: Re-Deploy After Code Changes or Tear Down
- **Re-deploy updated Lambdas & S3 frontend:** Re-run `./setup-floci.sh` (updates existing Lambda zip packages and re-syncs `/frontend` to S3).
- **Stop Floci:**
  ```bash
  docker compose down
  ```
- **Reset all local Floci state:**
  ```bash
  docker compose down && rm -rf floci-data .build
  ```

---

## Alternative: Local Unified Dev Server (`http://localhost:3000`)

For fast local development without Docker/Floci, run the unified Node.js gateway that serves `/frontend` and mounts all 3 MVC Lambda routers behind the identical security middleware stack:
```bash
npm install
npm run dev
```
- Open **`http://localhost:3000`** and verify **`http://localhost:3000/api/health`** returns `200 OK`.
- When `DATABASE_URL` is a real Neon PostgreSQL URL, the server connects over TLS (`sslmode=require`). When left as a placeholder in `.env`, an embedded PostgreSQL engine automatically initializes `backend/migrations/001_init.sql` for zero-config local testing.
- Run the Postman/Newman suite against port 3000:
  ```bash
  npx newman run tests/freelancer-crm.postman_collection.json --env-var baseUrl=http://localhost:3000
  ```

---

## Security Controls Enforced

| Control | Implementation |
| --- | --- |
| **SQL Injection Defense** | 100% parameterized `$1, $2` queries via `pg`; `sort` validated against explicit allowlists; SQLi syntax rejected with `400`. |
| **Ownership Isolation (IDOR)** | Every CRM query scopes `AND owner_id = $userId`, returning `404` for missing or foreign records. |
| **Authentication & Sessions** | `bcrypt` (cost 12) password hashes; opaque 256-bit tokens stored strictly as SHA-256 hashes in `sessions`; delivered via `HttpOnly`, `Secure`, `SameSite=Lax` cookies (zero browser storage tokens). |
| **Brute-Force Protection** | PostgreSQL-backed `login_attempts` tracking locks out after 5 failed attempts in 15 minutes (`429`). |
| **CSRF & CORS Defense** | Exact origin allowlist (never `*` on authenticated routes), `Origin` verification, `Content-Type: application/json`, and `X-Requested-With: Fetch` on `POST`/`PATCH`/`DELETE` (`403`). |
| **XSS & Link Safety** | Zero `innerHTML` in frontend (`textContent` only), strict CSP (`script-src 'self'`), and `https://`-only proposal URL validation at both API (`400`) and PostgreSQL `CHECK` constraint levels. |
| **RBAC Separation & Audit** | Admins are blocked from all CRM tables (`403`), cannot suspend/delete themselves or other admins (`409`), and all auth/admin actions write PII-free entries to `audit_events`. |
| **Optimistic Concurrency** | `PATCH /api/deals/:id/stage` requires `expected_from_stage` inside a `FOR UPDATE` transaction and returns `409 Conflict` on stale transitions. |
