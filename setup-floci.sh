#!/usr/bin/env bash
# ==============================================================================
# setup-floci.sh — Provision Freelancer CRM AWS Infrastructure on Floci
# Works across Linux, macOS, WSL, and Windows Git Bash.
# Provisions: S3 Static Site, DynamoDB (with TTL), SNS Topic + Lambda Consumer,
#             Secrets Manager (ExchangeRate API key + Session HMAC secret),
#             Least-Privilege IAM Roles, 3 Lambda Microservices, & API Gateway.
# ==============================================================================
set -euo pipefail

# Prevent Windows Git Bash / MSYS2 path mangling and AWS CLI interactive pager hangs
export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"
export AWS_PAGER=""

TMP_DIR=".build/tmp"
mkdir -p "${TMP_DIR}"
trap 'rm -rf "${TMP_DIR}"' EXIT

# Load local .env safely (stripping Windows CRLF \r line endings if present)
if [[ -f ".env" ]]; then
  tr -d '\r' < ".env" > "${TMP_DIR}/env.clean"
  set -a
  # shellcheck disable=SC1090
  source "${TMP_DIR}/env.clean"
  set +a
fi

# Verify required CLI tools
for bin in aws curl node npm; do
  if ! command -v "${bin}" >/dev/null 2>&1; then
    echo "ERROR: Required tool '${bin}' is not installed or not in PATH."
    exit 1
  fi
done

AWS_REGION="${AWS_REGION:-us-east-1}"
AWS_ENDPOINT_URL="${AWS_ENDPOINT_URL:-http://localhost:4566}"
AWS_ENDPOINT_URL="${AWS_ENDPOINT_URL%/}"
export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"
export AWS_DEFAULT_REGION="${AWS_REGION}"

BUCKET_NAME="${S3_FRONTEND_BUCKET:-freelancer-crm-frontend}"
RATES_TABLE="${DYNAMODB_RATES_TABLE:-ExchangeRatesCache}"
SNS_TOPIC_NAME="ReminderAlertsTopic"
EXCHANGE_SECRET_NAME="${EXCHANGE_RATE_SECRET_NAME:-freelancer-crm/exchangerate-api-key}"
SESSION_SECRET_NAME="${SESSION_SECRET_NAME:-freelancer-crm/session-secret}"
API_NAME="freelancer-crm-api"
STAGE_NAME="prod"

# Warn clearly if Neon DATABASE_URL is still a placeholder
if [[ -z "${DATABASE_URL:-}" || "${DATABASE_URL:-}" == *YOUR_NEON_* ]]; then
  echo "WARNING: DATABASE_URL is not configured with a real Neon PostgreSQL URL."
  echo "         Lambda /api/health will return 503 until you set DATABASE_URL in .env and re-run ./setup-floci.sh."
fi

aws_floci() {
  aws --endpoint-url="${AWS_ENDPOINT_URL}" --region="${AWS_REGION}" --no-cli-pager "$@"
}

upsert_secret() {
  local secret_name="$1"
  local description="$2"
  local payload="$3"
  if aws_floci secretsmanager describe-secret --secret-id "${secret_name}" >/dev/null 2>&1; then
    aws_floci secretsmanager put-secret-value \
      --secret-id "${secret_name}" \
      --secret-string "${payload}" >/dev/null
  else
    aws_floci secretsmanager create-secret \
      --name "${secret_name}" \
      --description "${description}" \
      --secret-string "${payload}" >/dev/null
  fi
}

find_working_python() {
  for candidate in python python3 py; do
    if command -v "${candidate}" >/dev/null 2>&1; then
      if "${candidate}" -c "import zipfile" >/dev/null 2>&1; then
        echo "${candidate}"
        return 0
      fi
    fi
  done
  return 1
}

create_zip_archive() {
  local src_dir="$1"
  local out_zip="$2"
  rm -f "${out_zip}"
  if command -v zip >/dev/null 2>&1; then
    (cd "${src_dir}" && zip -qr "../../lambdas/$(basename "${out_zip}")" .)
    return 0
  fi

  local py_bin=""
  if py_bin=$(find_working_python); then
    "${py_bin}" -c '
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
    for root, _, files in os.walk(src):
        for f in files:
            full = os.path.join(root, f)
            arcname = os.path.relpath(full, src).replace(os.sep, "/")
            zf.write(full, arcname)
' "${src_dir}" "${out_zip}"
    return 0
  fi

  if command -v powershell.exe >/dev/null 2>&1; then
    powershell.exe -NoProfile -Command "Compress-Archive -Path '${src_dir}/*' -DestinationPath '${out_zip}' -Force"
    return 0
  fi

  echo "ERROR: No zip utility found. Install 'zip' or 'python'."
  exit 1
}

echo "==> Checking Floci availability at ${AWS_ENDPOINT_URL}..."
FLOCI_HTTP_CODE=$(curl -sS -o /dev/null -w "%{http_code}" --connect-timeout 3 "${AWS_ENDPOINT_URL}/_localstack/health" 2>/dev/null || echo "000")
if [[ "${FLOCI_HTTP_CODE}" == "000" ]]; then
  FLOCI_HTTP_CODE=$(curl -sS -o /dev/null -w "%{http_code}" --connect-timeout 3 "${AWS_ENDPOINT_URL}/" 2>/dev/null || echo "000")
fi
if [[ "${FLOCI_HTTP_CODE}" == "000" ]]; then
  echo "ERROR: Cannot connect to Floci at ${AWS_ENDPOINT_URL}."
  echo "Start it first with: docker compose up -d"
  exit 1
fi
echo "    Floci is reachable (HTTP ${FLOCI_HTTP_CODE})."

# ------------------------------------------------------------------------------
# 1. Amazon S3 — Static Frontend Hosting Bucket
# ------------------------------------------------------------------------------
echo "==> [1/7] Provisioning S3 bucket: ${BUCKET_NAME}"
aws_floci s3api create-bucket --bucket "${BUCKET_NAME}" >/dev/null 2>&1 || true

aws_floci s3 website "s3://${BUCKET_NAME}" \
  --index-document index.html \
  --error-document index.html >/dev/null 2>&1 || echo "    (Note: s3 website configuration skipped or already set)"

cat > "${TMP_DIR}/s3-bucket-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadFrontendAssets",
      "Effect": "Allow",
      "Principal": "*",
      "Action": ["s3:GetObject"],
      "Resource": ["arn:aws:s3:::${BUCKET_NAME}/*"]
    }
  ]
}
EOF
aws_floci s3api put-bucket-policy \
  --bucket "${BUCKET_NAME}" \
  --policy "file://${TMP_DIR}/s3-bucket-policy.json" >/dev/null 2>&1 || echo "    (Note: s3 bucket policy skipped)"

# ------------------------------------------------------------------------------
# 2. Amazon DynamoDB — ExchangeRatesCache with 24h TTL
# ------------------------------------------------------------------------------
echo "==> [2/7] Provisioning DynamoDB table: ${RATES_TABLE}"
aws_floci dynamodb create-table \
  --table-name "${RATES_TABLE}" \
  --attribute-definitions AttributeName=base_currency,AttributeType=S \
  --key-schema AttributeName=base_currency,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST >/dev/null 2>&1 || true

aws_floci dynamodb update-time-to-live \
  --table-name "${RATES_TABLE}" \
  --time-to-live-specification "Enabled=true,AttributeName=expires_at" >/dev/null 2>&1 || true

# ------------------------------------------------------------------------------
# 3. Amazon SNS — ReminderAlertsTopic
# ------------------------------------------------------------------------------
echo "==> [3/7] Provisioning SNS topic & CloudWatch Log Groups..."
SNS_TOPIC_ARN=$(aws_floci sns create-topic --name "${SNS_TOPIC_NAME}" --query 'TopicArn' --output text | tr -d '\r')
echo "    SNS Topic ARN: ${SNS_TOPIC_ARN}"

LOG_GROUP_PREFIX="${CLOUDWATCH_LOG_GROUP_PREFIX:-/aws/lambda}"
for lg in pipeline-lambda clients-auth-lambda reminders-dashboard-lambda local-api-gateway; do
  aws_floci logs create-log-group --log-group-name "${LOG_GROUP_PREFIX}/${lg}" >/dev/null 2>&1 || true
done
echo "    CloudWatch Log Groups ready under ${LOG_GROUP_PREFIX}/"

# ------------------------------------------------------------------------------
# 4. AWS Secrets Manager — ExchangeRate-API Key & Session HMAC Secret
# ------------------------------------------------------------------------------
echo "==> [4/7] Provisioning Secrets Manager secrets..."
RESOLVED_SESSION_SECRET="${SESSION_SECRET:-}"
if [[ -z "${RESOLVED_SESSION_SECRET}" || "${RESOLVED_SESSION_SECRET}" == YOUR_* ]]; then
  RESOLVED_SESSION_SECRET=$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")
fi

EXCHANGE_PAYLOAD=$(node -e "console.log(JSON.stringify({ apiKey: process.env.EXCHANGE_RATE_API_KEY || '' }))")
SESSION_PAYLOAD=$(RESOLVED_SESSION_SECRET="${RESOLVED_SESSION_SECRET}" node -e "console.log(JSON.stringify({ sessionSecret: process.env.RESOLVED_SESSION_SECRET }))")

upsert_secret "${EXCHANGE_SECRET_NAME}" "ExchangeRate-API key for Freelancer CRM pipeline and dashboard services" "${EXCHANGE_PAYLOAD}"
upsert_secret "${SESSION_SECRET_NAME}" "HMAC-SHA256 secret for Freelancer CRM server-side session token hashing" "${SESSION_PAYLOAD}"

# ------------------------------------------------------------------------------
# 5. AWS IAM — Least-Privilege Execution Roles for 3 Lambdas
# ------------------------------------------------------------------------------
echo "==> [5/7] Provisioning least-privilege IAM roles..."
cat > "${TMP_DIR}/lambda-trust.json" <<'EOF'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "lambda.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
EOF

create_role() {
  local role_name="$1"
  local policy_file="$2"
  aws_floci iam create-role \
    --role-name "${role_name}" \
    --assume-role-policy-document "file://${TMP_DIR}/lambda-trust.json" >/dev/null 2>&1 || true
  aws_floci iam put-role-policy \
    --role-name "${role_name}" \
    --policy-name "${role_name}-inline-policy" \
    --policy-document "file://${policy_file}" >/dev/null 2>&1 || echo "    (Note: IAM inline policy skipped for ${role_name})"
}

cat > "${TMP_DIR}/pipeline-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:${AWS_REGION}:000000000000:log-group:/aws/lambda/pipeline-lambda:*"
    },
    {
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:${AWS_REGION}:000000000000:table/${RATES_TABLE}"
    },
    {
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": [
        "arn:aws:secretsmanager:${AWS_REGION}:000000000000:secret:${EXCHANGE_SECRET_NAME}*",
        "arn:aws:secretsmanager:${AWS_REGION}:000000000000:secret:${SESSION_SECRET_NAME}*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": ["sns:Publish"],
      "Resource": "${SNS_TOPIC_ARN}"
    }
  ]
}
EOF
create_role "pipeline-lambda-role" "${TMP_DIR}/pipeline-policy.json"

cat > "${TMP_DIR}/clients-auth-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:${AWS_REGION}:000000000000:log-group:/aws/lambda/clients-auth-lambda:*"
    },
    {
      "Effect": "Allow",
      "Action": ["logs:DescribeLogGroups", "logs:DescribeLogStreams", "logs:FilterLogEvents", "logs:GetLogEvents"],
      "Resource": "arn:aws:logs:${AWS_REGION}:000000000000:log-group:/aws/lambda/*"
    },
    {
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": "arn:aws:secretsmanager:${AWS_REGION}:000000000000:secret:${SESSION_SECRET_NAME}*"
    }
  ]
}
EOF
create_role "clients-auth-lambda-role" "${TMP_DIR}/clients-auth-policy.json"

cat > "${TMP_DIR}/reminders-dashboard-policy.json" <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:${AWS_REGION}:000000000000:log-group:/aws/lambda/reminders-dashboard-lambda:*"
    },
    {
      "Effect": "Allow",
      "Action": ["dynamodb:GetItem", "dynamodb:PutItem"],
      "Resource": "arn:aws:dynamodb:${AWS_REGION}:000000000000:table/${RATES_TABLE}"
    },
    {
      "Effect": "Allow",
      "Action": ["secretsmanager:GetSecretValue"],
      "Resource": [
        "arn:aws:secretsmanager:${AWS_REGION}:000000000000:secret:${EXCHANGE_SECRET_NAME}*",
        "arn:aws:secretsmanager:${AWS_REGION}:000000000000:secret:${SESSION_SECRET_NAME}*"
      ]
    }
  ]
}
EOF
create_role "reminders-dashboard-lambda-role" "${TMP_DIR}/reminders-dashboard-policy.json"

# ------------------------------------------------------------------------------
# 6. AWS Lambda — Package, Deploy 3 Microservices & Subscribe SNS Consumer
# ------------------------------------------------------------------------------
echo "==> [6/7] Packaging and deploying 3 Lambda functions..."
if [[ ! -d "backend/node_modules/@aws-sdk/client-cloudwatch-logs" ]]; then
  echo "    Installing backend runtime dependencies..."
  (cd backend && npm install --omit=dev)
fi

mkdir -p .build/lambdas

package_lambda() {
  local name="$1"
  local dir="$2"
  local stage_dir=".build/lambdas/${name}"
  local zip_path=".build/lambdas/${name}.zip"
  rm -rf "${stage_dir}" "${zip_path}"
  mkdir -p "${stage_dir}/lambdas" "${stage_dir}/shared"
  cp backend/package.json "${stage_dir}/"
  cp -R backend/node_modules "${stage_dir}/"
  cp -R backend/shared/* "${stage_dir}/shared/"
  cp -R "backend/lambdas/${dir}" "${stage_dir}/lambdas/${dir}"
  create_zip_archive "${stage_dir}" "${zip_path}"
}

package_lambda "pipeline-lambda" "pipeline"
package_lambda "clients-auth-lambda" "clients-auth"
package_lambda "reminders-dashboard-lambda" "reminders-dashboard"

# Lambda container reaches Floci on Docker host network
LAMBDA_AWS_ENDPOINT="${LAMBDA_AWS_ENDPOINT:-http://host.docker.internal:4566}"
CORS_ORIGINS_VALUE="${CORS_ORIGINS:-http://localhost:3000,http://127.0.0.1:3000,http://localhost:4566,http://127.0.0.1:4566,http://${BUCKET_NAME}.localhost.floci.io:4566,http://${BUCKET_NAME}.s3-website.${AWS_REGION}.localhost.floci.local:4566}"

# Default COOKIE_SECURE to false for plain-HTTP local Floci endpoints, true for HTTPS
if [[ -z "${COOKIE_SECURE:-}" ]]; then
  if [[ "${AWS_ENDPOINT_URL}" == https://* ]]; then
    RESOLVED_COOKIE_SECURE="true"
  else
    RESOLVED_COOKIE_SECURE="false"
  fi
else
  RESOLVED_COOKIE_SECURE="${COOKIE_SECURE}"
fi

# Generate JSON environment file in relative .build/tmp (cross-platform + handles commas in CORS_ORIGINS)
LAMBDA_ENV_FILE="${TMP_DIR}/lambda-env.json" \
LAMBDA_AWS_ENDPOINT="${LAMBDA_AWS_ENDPOINT}" \
CORS_ORIGINS_VALUE="${CORS_ORIGINS_VALUE}" \
RATES_TABLE="${RATES_TABLE}" \
SNS_TOPIC_ARN="${SNS_TOPIC_ARN}" \
EXCHANGE_SECRET_NAME="${EXCHANGE_SECRET_NAME}" \
SESSION_SECRET_NAME="${SESSION_SECRET_NAME}" \
RESOLVED_COOKIE_SECURE="${RESOLVED_COOKIE_SECURE}" \
LOG_GROUP_PREFIX="${LOG_GROUP_PREFIX}" \
node -e '
const fs = require("node:fs");
const envPayload = {
  Variables: {
    NODE_ENV: "production",
    DATABASE_URL: process.env.DATABASE_URL || "",
    CORS_ORIGINS: process.env.CORS_ORIGINS_VALUE || "",
    AWS_REGION: process.env.AWS_REGION || "us-east-1",
    AWS_ACCESS_KEY_ID: process.env.AWS_ACCESS_KEY_ID || "test",
    AWS_SECRET_ACCESS_KEY: process.env.AWS_SECRET_ACCESS_KEY || "test",
    AWS_ENDPOINT_URL: process.env.LAMBDA_AWS_ENDPOINT || "",
    DYNAMODB_RATES_TABLE: process.env.RATES_TABLE || "ExchangeRatesCache",
    SNS_REMINDER_TOPIC_ARN: process.env.SNS_TOPIC_ARN || "",
    EXCHANGE_RATE_SECRET_NAME: process.env.EXCHANGE_SECRET_NAME || "freelancer-crm/exchangerate-api-key",
    SESSION_SECRET_NAME: process.env.SESSION_SECRET_NAME || "freelancer-crm/session-secret",
    CLOUDWATCH_LOG_GROUP_PREFIX: process.env.LOG_GROUP_PREFIX || "/aws/lambda",
    CLOUDWATCH_ENABLED: "true",
    SESSION_COOKIE_NAME: process.env.SESSION_COOKIE_NAME || "crm_session",
    COOKIE_SECURE: process.env.RESOLVED_COOKIE_SECURE || "false",
    COOKIE_SAMESITE: process.env.COOKIE_SAMESITE || "Lax",
    ADMIN_BOOTSTRAP_SECRET: process.env.ADMIN_BOOTSTRAP_SECRET || "",
  },
};
fs.writeFileSync(process.env.LAMBDA_ENV_FILE, JSON.stringify(envPayload, null, 2));
'

deploy_lambda() {
  local fn_name="$1"
  local handler="$2"
  local role_arn="$3"
  local zip_file=".build/lambdas/${fn_name}.zip"

  echo "    Deploying ${fn_name}..."
  if aws_floci lambda get-function --function-name "${fn_name}" >/dev/null 2>&1; then
    aws_floci lambda update-function-code \
      --function-name "${fn_name}" \
      --zip-file "fileb://${zip_file}" >/dev/null
    aws_floci lambda update-function-configuration \
      --function-name "${fn_name}" \
      --handler "${handler}" \
      --runtime nodejs20.x \
      --timeout 15 \
      --memory-size 256 \
      --environment "file://${TMP_DIR}/lambda-env.json" >/dev/null
  else
    aws_floci lambda create-function \
      --function-name "${fn_name}" \
      --runtime nodejs20.x \
      --role "${role_arn}" \
      --handler "${handler}" \
      --timeout 15 \
      --memory-size 256 \
      --environment "file://${TMP_DIR}/lambda-env.json" \
      --zip-file "fileb://${zip_file}" >/dev/null
  fi
}

deploy_lambda "pipeline-lambda" "lambdas/pipeline/index.handler" "arn:aws:iam::000000000000:role/pipeline-lambda-role"
deploy_lambda "clients-auth-lambda" "lambdas/clients-auth/index.handler" "arn:aws:iam::000000000000:role/clients-auth-lambda-role"
deploy_lambda "reminders-dashboard-lambda" "lambdas/reminders-dashboard/index.handler" "arn:aws:iam::000000000000:role/reminders-dashboard-lambda-role"

# Wire ReminderAlertsTopic -> reminders-dashboard-lambda SNS subscription
REMINDERS_LAMBDA_ARN="arn:aws:lambda:${AWS_REGION}:000000000000:function:reminders-dashboard-lambda"
echo "    Subscribing reminders-dashboard-lambda to ${SNS_TOPIC_NAME}..."
aws_floci lambda add-permission \
  --function-name "reminders-dashboard-lambda" \
  --statement-id "sns-reminder-alerts-invoke" \
  --action "lambda:InvokeFunction" \
  --principal "sns.amazonaws.com" \
  --source-arn "${SNS_TOPIC_ARN}" >/dev/null 2>&1 || true

aws_floci sns subscribe \
  --topic-arn "${SNS_TOPIC_ARN}" \
  --protocol "lambda" \
  --notification-endpoint "${REMINDERS_LAMBDA_ARN}" >/dev/null 2>&1 || true

# ------------------------------------------------------------------------------
# 7. Amazon API Gateway — Route /api/* to the 3 Lambda Functions (Idempotent)
# ------------------------------------------------------------------------------
echo "==> [7/7] Provisioning API Gateway REST API: ${API_NAME}"
EXISTING_API_ID=$(aws_floci apigateway get-rest-apis --query "items[?name=='${API_NAME}'].id | [0]" --output text 2>/dev/null | tr -d '\r' || echo "None")
if [[ -n "${EXISTING_API_ID}" && "${EXISTING_API_ID}" != "None" ]]; then
  aws_floci apigateway delete-rest-api --rest-api-id "${EXISTING_API_ID}" >/dev/null 2>&1 || true
fi

API_ID=$(aws_floci apigateway create-rest-api --name "${API_NAME}" --query 'id' --output text | tr -d '\r')
ROOT_ID=$(aws_floci apigateway get-resources --rest-api-id "${API_ID}" --query 'items[0].id' --output text | tr -d '\r')
API_RESOURCE_ID=$(aws_floci apigateway create-resource --rest-api-id "${API_ID}" --parent-id "${ROOT_ID}" --path-part "api" --query 'id' --output text | tr -d '\r')

# Grant API Gateway invocation permission on all 3 Lambdas
for fn in pipeline-lambda clients-auth-lambda reminders-dashboard-lambda; do
  aws_floci lambda add-permission \
    --function-name "${fn}" \
    --statement-id "apigw-${API_ID}-invoke" \
    --action "lambda:InvokeFunction" \
    --principal "apigateway.amazonaws.com" \
    --source-arn "arn:aws:execute-api:${AWS_REGION}:000000000000:${API_ID}/*/*" >/dev/null 2>&1 || true
done

wire_lambda_route() {
  local parent_id="$1"
  local path_part="$2"
  local fn_name="$3"
  local fn_arn="arn:aws:lambda:${AWS_REGION}:000000000000:function:${fn_name}"
  local uri="arn:aws:apigateway:${AWS_REGION}:lambda:path/2015-03-31/functions/${fn_arn}/invocations"

  local res_id
  res_id=$(aws_floci apigateway create-resource \
    --rest-api-id "${API_ID}" \
    --parent-id "${parent_id}" \
    --path-part "${path_part}" \
    --query 'id' --output text | tr -d '\r')

  aws_floci apigateway put-method \
    --rest-api-id "${API_ID}" \
    --resource-id "${res_id}" \
    --http-method ANY \
    --authorization-type NONE >/dev/null

  aws_floci apigateway put-integration \
    --rest-api-id "${API_ID}" \
    --resource-id "${res_id}" \
    --http-method ANY \
    --type AWS_PROXY \
    --integration-http-method POST \
    --uri "${uri}" >/dev/null

  local proxy_id
  proxy_id=$(aws_floci apigateway create-resource \
    --rest-api-id "${API_ID}" \
    --parent-id "${res_id}" \
    --path-part "{proxy+}" \
    --query 'id' --output text | tr -d '\r')

  aws_floci apigateway put-method \
    --rest-api-id "${API_ID}" \
    --resource-id "${proxy_id}" \
    --http-method ANY \
    --authorization-type NONE >/dev/null

  aws_floci apigateway put-integration \
    --rest-api-id "${API_ID}" \
    --resource-id "${proxy_id}" \
    --http-method ANY \
    --type AWS_PROXY \
    --integration-http-method POST \
    --uri "${uri}" >/dev/null
}

# Pipeline service
wire_lambda_route "${API_RESOURCE_ID}" "deals" "pipeline-lambda"

# Clients, Timeline, Proposals, Auth & Admin service
wire_lambda_route "${API_RESOURCE_ID}" "auth" "clients-auth-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "clients" "clients-auth-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "interactions" "clients-auth-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "proposals" "clients-auth-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "admin" "clients-auth-lambda"

# Reminders, Dashboard & Health service
wire_lambda_route "${API_RESOURCE_ID}" "reminders" "reminders-dashboard-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "dashboard" "reminders-dashboard-lambda"
wire_lambda_route "${API_RESOURCE_ID}" "health" "reminders-dashboard-lambda"

aws_floci apigateway create-deployment \
  --rest-api-id "${API_ID}" \
  --stage-name "${STAGE_NAME}" >/dev/null

API_GATEWAY_BASE_URL="${AWS_ENDPOINT_URL}/restapis/${API_ID}/${STAGE_NAME}/_user_request_"

# Stage static frontend with generated js/config.js pointing to Floci API Gateway
# (never modifies tracked frontend/js/config.js and uses zero inline scripts)
echo "==> Staging and uploading static frontend files to s3://${BUCKET_NAME}/"
rm -rf .build/frontend
mkdir -p .build/frontend
cp -R frontend/* .build/frontend/
cat > .build/frontend/js/config.js <<EOF
// Auto-generated by setup-floci.sh for S3 static hosting on Floci.
export const API_BASE = '${API_GATEWAY_BASE_URL}';
EOF

# Upload with explicit MIME Content-Types so browsers strictly load ES modules & CSS from S3
aws_floci s3 cp .build/frontend/index.html "s3://${BUCKET_NAME}/index.html" \
  --content-type "text/html; charset=utf-8" >/dev/null

for css_file in .build/frontend/css/*.css; do
  [[ -f "${css_file}" ]] || continue
  aws_floci s3 cp "${css_file}" "s3://${BUCKET_NAME}/css/$(basename "${css_file}")" \
    --content-type "text/css; charset=utf-8" >/dev/null
done

for js_file in .build/frontend/js/*.js; do
  [[ -f "${js_file}" ]] || continue
  aws_floci s3 cp "${js_file}" "s3://${BUCKET_NAME}/js/$(basename "${js_file}")" \
    --content-type "application/javascript; charset=utf-8" >/dev/null
done

echo ""
echo "=============================================================================="
echo "Floci provisioning complete!"
echo "  API Gateway Base URL : ${API_GATEWAY_BASE_URL}"
echo "  S3 Frontend URL      : ${AWS_ENDPOINT_URL}/${BUCKET_NAME}/index.html"
echo "  DynamoDB Cache Table : ${RATES_TABLE}"
echo "  SNS Alerts Topic ARN : ${SNS_TOPIC_ARN} -> reminders-dashboard-lambda"
echo "  Secrets Manager Keys : ${EXCHANGE_SECRET_NAME}, ${SESSION_SECRET_NAME}"
echo ""
echo "Next: Run ./tests/verify-floci.sh to verify S3 -> API Gateway -> 3 Lambdas."
echo "=============================================================================="
