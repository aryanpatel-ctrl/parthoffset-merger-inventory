#!/usr/bin/env bash
# Is the live code exactly what was built? (every file against the release's fingerprint)
set -euo pipefail
cd /root/new_parth_offset/current
sha256sum --quiet -c MANIFEST.sha256 && echo "✅ $(cat VERSION): unchanged"
