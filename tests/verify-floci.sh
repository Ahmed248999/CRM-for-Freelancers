#!/usr/bin/env bash
# ==============================================================================
# tests/verify-floci.sh — End-to-End Floci Deployment, Security & CloudWatch Test
# Delegates to the cross-platform Node.js suite (tests/test-deploy.js) so it runs
# reliably on Windows Git Bash, WSL, macOS, and Linux without curl/sed/CRLF bugs.
# ==============================================================================
set -euo pipefail

export MSYS_NO_PATHCONV=1
export MSYS2_ARG_CONV_EXCL="*"
export AWS_PAGER=""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: Node.js is required to run the Floci verification suite."
  exit 1
fi

if [[ ! -f "${ROOT_DIR}/tests/test-deploy.js" ]]; then
  echo "ERROR: Missing ${ROOT_DIR}/tests/test-deploy.js."
  echo "Sync/download the full updated project files (including tests/test-deploy.js, tests/test-local.js, and tests/lib/crm-suite.js) and run 'npm install' first."
  exit 1
fi

cd "${ROOT_DIR}"
exec node tests/test-deploy.js "$@"
