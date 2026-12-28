#!/usr/bin/env bash
# Is the live code exactly what was built, with nothing added? And does it answer?
set -euo pipefail
. "$(dirname "$0")/target.sh"
cd "$APP/current"
sha256sum --quiet -c MANIFEST.sha256
extra="$(comm -13 <(cut -c67- MANIFEST.sha256 | LC_ALL=C sort) <(find . -type f ! -name MANIFEST.sha256 -printf '%P\n' | LC_ALL=C sort))"
[ -z "$extra" ] || { echo "!! files that were not in the release:"; echo "$extra" | head; exit 1; }
curl -fsS -m 5 "http://127.0.0.1:$API_PORT/health" >/dev/null
echo "✅ $(cat VERSION): unchanged and healthy"
