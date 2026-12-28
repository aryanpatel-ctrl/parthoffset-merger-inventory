#!/usr/bin/env bash
# On the server, as the app's own user: puts releases/<version> live. Fingerprint, backup, migrations, switch `current`,
# restart, health check; back to the release before when it does not come up healthy.
set -euo pipefail
. "$(dirname "$0")/target.sh"
V="${1:?version}"; R="$APP/releases/$V"; CTL="sudo -n /usr/local/sbin/$NAME-ctl"
unset NODE_OPTIONS
exec 9>"$APP/shared/deploy.lock"; flock -n 9 || { echo "Another deploy is running"; exit 1; }
cd "$APP"
echo "== $V: fingerprint";  (cd "$R" && sha256sum --quiet -c MANIFEST.sha256)
echo "== $V: backup";       $CTL backup before-"$V"
echo "== $V: migrations"
(set -a; . "$APP/shared/migrate.env"; set +a; cd "$R/backend" && node dist/db/migrate.js)
PREV=""; if [ -L current ] && [ -d "$(readlink current)" ]; then PREV="$(readlink -f current)"; fi
switch() { ln -sfn "$1" current.new && mv -Tf current.new current; $CTL restart; }
healthy() { for _ in $(seq 1 30); do curl -fsS -m 3 "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
echo "== $V: start"; switch "$R"
screens() { curl -fsS -m 5 -L -k --resolve "$HOST:80:127.0.0.1" --resolve "$HOST:443:127.0.0.1" "http://$HOST/" | grep -q '<div id="root"'; }
if ! healthy; then why="the API does not answer"; elif ! screens; then why="the screens do not open"; else why=""; fi
if [ -n "$why" ]; then
  echo "!! $V: $why"; $CTL logs | grep -v "RouterExplorer\|RoutesResolver\|InstanceLoader" | tail -30 || true
  if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$R" ]; then echo "== back to $(basename "$PREV")"; switch "$PREV"; healthy && echo "$(basename "$PREV") is running again"; else rm -f current; fi
  echo "The database keeps the new version's migrations; the backup before them: backups/before-$V.dump"
  exit 1
fi
date -u +%FT%TZ > "$APP/shared/activated-$V"
# The last four releases are kept (never the live one)
ls -1dt "$APP"/releases/*/ | tail -n +5 | while read -r old; do [ "$(readlink -f "$old")" = "$(readlink -f current)" ] || rm -rf "$old"; done
echo "✅ $V is live on https://$HOST"
