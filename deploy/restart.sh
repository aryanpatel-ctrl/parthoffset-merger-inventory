#!/usr/bin/env bash
# Starts the live release again (after a reboot the server does it by itself)
set -euo pipefail
. "$(dirname "$0")/target.sh"
sudo -n "/usr/local/sbin/$NAME-ctl" restart
for _ in $(seq 1 30); do curl -fsS -m 3 "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1 && { echo "✅ restarted $(cat "$APP/current/VERSION")"; exit 0; }; sleep 2; done
echo "!! not healthy after the restart"; exit 1
