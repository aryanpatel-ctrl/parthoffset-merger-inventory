#!/usr/bin/env bash
# Put a release of parthoffset_merged live (run on the server by the pipeline):
#   printf '%s\n' "$ENV_KEY" | bash /root/parthoffset_merged/releases/<version>/deploy/activate.sh <version>
# 1. the release's files are checked against the fingerprint made by the pipeline (MANIFEST.sha256)
# 2. backend packages installed (production only), shared settings / uploads / logs linked in
# 3. "current" switched to it and our own pm2 restarted with the settings key read from stdin (never written)
# 4. health check (the API must report the expected database); if it or any step after the switch fails, the
#    previous release is switched back
# 5. the last 3 releases put live are kept
# Works only inside /root/parthoffset_merged; nothing else on the server is touched.
set -euo pipefail
R=/root/parthoffset_merged
V="${1:?release version}"
NEW="$R/releases/$V"
[ -d "$NEW/backend" ] && [ -d "$NEW/web" ] || { echo "No release $V in $R/releases"; exit 1; }
[ -f "$R/shared/.env.enc" ] || { echo "The encrypted settings $R/shared/.env.enc are missing"; exit 1; }
read -r ENV_KEY || true
[ "${#ENV_KEY}" -eq 64 ] || { echo "The settings key was not given (64 hex characters on stdin)"; exit 1; }
export ENV_KEY
PREV="$(readlink "$R/current" || true)"
[ "$PREV" != "$NEW" ] || echo "Note: $V is already the live release; there is no earlier one to go back to if this fails"

cd "$NEW"
sha256sum --check --quiet MANIFEST.sha256 || { echo "Release files differ from what the pipeline built: stopped"; exit 1; }

cd "$NEW/backend"
npm ci --omit=dev --no-audit --no-fund --loglevel=error
rm -rf uploads logs core/logs .env .env.enc
mkdir -p "$R/shared/logs/core"
ln -s "$R/shared/.env.enc" .env.enc
ln -s "$R/shared/uploads" uploads
# Two log writers: utils/logger.js (backend/logs) and core/utils/logger.js (backend/core/logs); both kept in shared/
ln -s "$R/shared/logs" logs
ln -s "$R/shared/logs/core" core/logs

export PM2_HOME="$R/.pm2"
# The database this server must run on: the same name as REQUIRED_DB_NAME in deploy/ecosystem.config.js
DB=parthoffset_merged_test
# The API reloads in place (with the settings key); the website (pm2 serve, static files) is started fresh: a
# reload can leave it running without listening on 3120 (seen 2026-10-27), and a fresh start takes about a second
start_apps() {
  pm2 startOrReload "$R/ecosystem.config.js" --only merged-parth-backend --update-env >/dev/null || return 1
  pm2 delete merged-parth-web >/dev/null 2>&1 || true
  pm2 start "$R/ecosystem.config.js" --only merged-parth-web >/dev/null || return 1
}
# The database the API on 4120 says it runs on (/health data.db.name): "-" no answer / not our API, "?" a release
# that does not report it yet (before 2026-10-29). Any 2xx was not enough: a stray process on 4120 passed that.
api_db() {
  local body
  body="$(curl -fs --max-time 5 http://127.0.0.1:4120/health 2>/dev/null)" || { echo "-"; return 0; }
  printf '%s' "$body" | node -e 'let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => { let n = "-"; try { const b = JSON.parse(s); n = (b && b.data && b.data.db && b.data.db.name) || "?"; } catch (e) { /* not JSON: not our API */ } console.log(n); });'
}
# The release the API on 4120 says it is (/health data.release, from releases/<version>/VERSION; "?" before 2026-10-29)
api_release() {
  local body
  body="$(curl -fs --max-time 5 http://127.0.0.1:4120/health 2>/dev/null)" || { echo "-"; return 0; }
  printf '%s' "$body" | node -e 'let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => { let n = "-"; try { const b = JSON.parse(s); n = (b && b.data && b.data.release) || "?"; } catch (e) { /* not JSON */ } console.log(n); });'
}
# healthy [any-db]: the API answers on the right database as the release being put live, and the website answers.
# any-db (rollback only) also takes an older release that does not report its database or release.
healthy() {
  local db="-" rel="-"
  for _ in $(seq 1 30); do
    sleep 2
    db="$(api_db)"
    rel="$(api_release)"
    if [ "${1:-}" = any-db ]; then
      if { [ "$db" = "$DB" ] || [ "$db" = "?" ]; } && curl -fs -o /dev/null http://127.0.0.1:3120/; then return 0; fi
    elif [ "$db" = "$DB" ] && [ "$rel" = "$V" ] && curl -fs -o /dev/null http://127.0.0.1:3120/; then return 0; fi
  done
  echo "Health: the API on 4120 reports database \"$db\" release \"$rel\" (expected \"$DB\" / \"$V\"; - = no answer) or the website on 3120 does not answer"
  return 1
}

# From the switch on, ANY failure (a pm2 command, the health check, the connection dropping) puts the previous release
# back: set -e alone stopped the script with "current" switched and the new release not running
rollback() {
  trap - EXIT
  trap '' PIPE
  set +e
  echo "Putting $V live failed"
  tail -20 "$R/shared/logs/backend.err.log" 2>/dev/null
  if [ -n "$PREV" ] && [ "$PREV" != "$NEW" ] && [ -f "$PREV/deploy/ecosystem.config.js" ]; then
    ln -sfn "$PREV" "$R/current"
    cp "$PREV/deploy/ecosystem.config.js" "$R/ecosystem.config.js"
    if start_apps && healthy any-db; then echo "Rolled back to $(basename "$PREV")"; else echo "Rollback to $(basename "$PREV") is not healthy either"; fi
  else
    echo "No earlier release to go back to"
  fi
  exit 1
}
trap rollback EXIT
cp "$NEW/deploy/ecosystem.config.js" "$R/ecosystem.config.js"
ln -sfn "$NEW" "$R/current"
start_apps
healthy || { echo "Health check failed for $V"; exit 1; }
trap - EXIT

# Keep the 3 releases put live most recently, by ACTIVATED_AT written here (a folder's own time changes with a
# re-upload or npm ci; it is only the fallback for releases put live before 2026-10-29). The live release and the one
# before it (the rollback target) are always kept. "if" form: a false test as the loop's last command must not end
# a good deploy with exit 1.
date +%s > "$NEW/ACTIVATED_AT"
for d in "$R"/releases/*/; do
  d="${d%/}"
  case "$d" in *.tmp-*) continue ;; esac
  printf '%s %s\n' "$(cat "$d/ACTIVATED_AT" 2>/dev/null || stat -c %Y "$d")" "$d"
done | sort -rn | tail -n +4 | while read -r _ old; do
  if [ "$old" != "$NEW" ] && [ "$old" != "$PREV" ]; then rm -rf "$old"; fi
done
# Uploads that never finished (deploy-from-mac.sh unpacks into <version>.tmp-* first), after a day
find "$R/releases" -mindepth 1 -maxdepth 1 -name '*.tmp-*' -mmin +1440 -exec rm -rf {} + 2>/dev/null || true
echo "Live: $V"
