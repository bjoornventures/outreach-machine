#!/bin/zsh
# Push the hosted hub's environment to Vercel, straight from the Keychain. Values never touch a file
# or the chat: with-secrets.mjs injects them, this pipes each one into `vercel env add`.
#
#   cd outreach-dashboard && zsh scripts/vercel-env.sh [production|preview]
#
# Needs: `npm i -g vercel`, `vercel login` done once by Adam, and `vercel link` run in this folder
# (root directory = outreach-dashboard). Re-running overwrites existing values (--force).
set -euo pipefail
ENVIRONMENT="${1:-production}"
HOSTED_VARS=(
  APP_PASSWORD SESSION_SECRET CRON_TOKEN OWNER_NAME
  NEXT_PUBLIC_SUPABASE_URL SUPABASE_SERVICE_ROLE_KEY SECRETS_MASTER_KEY
  GOOGLE_OAUTH_CLIENT_ID GOOGLE_OAUTH_CLIENT_SECRET GOOGLE_OAUTH_REFRESH_TOKEN
  CALCOM_API_KEY CALENDLY_TOKEN VALUE_PAGE_BASE
)
SITE_URL="${SITE_URL:-https://hub.yourbrand.example}"

push() { # name value
  printf '%s' "$2" | vercel env add "$1" "$ENVIRONMENT" --force >/dev/null && echo "  ✓ $1" || echo "  ✗ $1"
}
echo "Pushing hosted env to Vercel ($ENVIRONMENT)…"
for v in "${HOSTED_VARS[@]}"; do
  val="$(node /Users/you/workspace/scripts/with-secrets.mjs node -e "process.stdout.write(process.env.${v}||'')")"
  if [[ -z "$val" ]]; then echo "  – $v (not in Keychain, skipped)"; continue; fi
  push "$v" "$val"
done
push HUB_MODE hosted
push NEXT_PUBLIC_SITE_URL "$SITE_URL"
push HUB_URL "$SITE_URL"
echo "Done. Never add SMTP_PASS_*, APIFY_*, VAULT_PATH, CLAUDE_* or EMAIL_* here: those stay on the Mac worker."
# BJOORN_SUPABASE_* is gone: the old second Supabase project was merged into the hub and deleted (7 Nov 2026).
# If Vercel still lists those two, remove them by hand: vercel env rm BJOORN_SUPABASE_URL production
