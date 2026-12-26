#!/usr/bin/env bash
# Puts releases/<version> live: packages, migrations (as the database owner), switch `current`, restart, health check;
# back to the release before when the check fails. Run by the pipeline (or by hand: bash activate.sh <version>)
set -euo pipefail
V="${1:?version}"
APP=/root/new_parth_offset
R="$APP/releases/$V"
cd "$APP"
[ -d "$R" ] || { echo "No release $V"; exit 1; }
echo "== $V: fingerprint"
(cd "$R" && sha256sum --quiet -c MANIFEST.sha256)
echo "== $V: packages"
(cd "$R/backend" && PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev --no-audit --no-fund --loglevel=error)
echo "== $V: migrations"
set -a; . "$APP/shared/.env"; set +a
(cd "$R/backend" && MIGRATION_DATABASE_URL="$MIGRATION_DATABASE_URL" APP_DB_ROLE="$APP_DB_ROLE" node dist/db/migrate.js)
PREV="$(readlink -f current 2>/dev/null || true)"
ln -sfn "$R" current.new && mv -Tf current.new current
echo "== $V: start"
pm2 startOrReload "$R/deploy/ecosystem.config.js" --update-env
ok=""
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT:-4130}/health" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:3130/" >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
if [ -z "$ok" ]; then
  echo "!! $V did not come up healthy"
  pm2 logs po-platform-api --lines 40 --nostream || true
  if [ -n "$PREV" ] && [ "$PREV" != "$R" ]; then
    echo "== back to $(basename "$PREV")"
    ln -sfn "$PREV" current.new && mv -Tf current.new current
    pm2 startOrReload "$PREV/deploy/ecosystem.config.js" --update-env
  fi
  exit 1
fi
date -u +%FT%TZ > "$R/ACTIVATED_AT"
pm2 save >/dev/null
# The last five releases are kept
ls -1dt "$APP"/releases/*/ | tail -n +6 | xargs -r rm -rf
echo "✅ $V is live"
