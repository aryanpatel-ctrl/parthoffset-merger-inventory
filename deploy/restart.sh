#!/usr/bin/env bash
# Start parthoffset_merged again (after a server reboot, or to reload settings), from the pipeline's "restart":
#   printf '%s\n' "$ENV_KEY" | bash /root/parthoffset_merged/current/deploy/restart.sh
# The settings key is read from stdin and never written on the server.
set -euo pipefail
R=/root/parthoffset_merged
read -r ENV_KEY || true
[ "${#ENV_KEY}" -eq 64 ] || { echo "The settings key was not given (64 hex characters on stdin)"; exit 1; }
export ENV_KEY
export PM2_HOME="$R/.pm2"
# The API reloads in place (with the settings key); the website (pm2 serve, static files) is started fresh: a
# reload can leave it running without listening on 3120 (seen 2026-10-27), and a fresh start takes about a second
start_apps() {
  pm2 startOrReload "$R/ecosystem.config.js" --only merged-parth-backend --update-env >/dev/null || return 1
  pm2 delete merged-parth-web >/dev/null 2>&1 || true
  pm2 start "$R/ecosystem.config.js" --only merged-parth-web >/dev/null || return 1
}
start_apps
# Healthy = the API on 4120 says it runs on this server's database (/health data.db.name; the same name as
# REQUIRED_DB_NAME in deploy/ecosystem.config.js) and the website answers on 3120. Any 2xx was not enough: a stray
# process on 4120 passed that. /health has no release version (its "version" is a fixed 1.0.0).
DB=parthoffset_merged_test
api_db() {
  local body
  body="$(curl -fs --max-time 5 http://127.0.0.1:4120/health 2>/dev/null)" || { echo "-"; return 0; }
  printf '%s' "$body" | node -e 'let s = ""; process.stdin.on("data", (d) => { s += d; }).on("end", () => { let n = "-"; try { const b = JSON.parse(s); n = (b && b.data && b.data.db && b.data.db.name) || "?"; } catch (e) { /* not JSON: not our API */ } console.log(n); });'
}
db="-"
for _ in $(seq 1 30); do
  sleep 2
  db="$(api_db)" || db="-"
  if [ "$db" = "$DB" ] && curl -fs -o /dev/null http://127.0.0.1:3120/; then
    echo "Running: $(cat "$R/current/VERSION")"
    exit 0
  fi
done
echo "Not healthy after restart: the API on 4120 reports database \"$db\" (expected \"$DB\"; - = no answer, ? = not reported) or the website on 3120 does not answer"
tail -20 "$R/shared/logs/backend.err.log" 2>/dev/null || true
exit 1
