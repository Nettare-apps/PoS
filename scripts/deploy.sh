#!/usr/bin/env bash
# Deploys Pour Register to Cloudflare Workers through the plain script API.
# Needs CLOUDFLARE_API_TOKEN (in Claude cloud sessions a dummy value works:
# the proxy injects the saved token) and the account id below.
set -euo pipefail
ACCOUNT="${CF_ACCOUNT_ID:-896687e42a7b968a3f2f04420cb99044}"
NAME="pour-register"
npm run build
node scripts/build-worker.mjs
curl -sS -X PUT "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/$NAME" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:-dummy}" \
  --form-string 'metadata={"main_module":"worker.mjs","compatibility_date":"2026-11-01"}' \
  -F "worker.mjs=@dist-worker.mjs;filename=worker.mjs;type=application/javascript+module" \
  | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const r=JSON.parse(d);if(!r.success){console.error(JSON.stringify(r.errors));process.exit(1)}console.log("uploaded:",r.result.id)})'
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT/workers/scripts/$NAME/subdomain" \
  -H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN:-dummy}" \
  -H "Content-Type: application/json" \
  --data '{"enabled":true,"previews_enabled":false}' >/dev/null
echo "live: https://$NAME.conner-obyrne.workers.dev"
