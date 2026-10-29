#!/usr/bin/env bash
# Is the live code exactly what the pipeline built? (daily and on demand from the pipeline's "verify")
#   bash /root/parthoffset_merged/current/deploy/verify.sh
# Fails (and so GitHub e-mails the owner) when a file of the live release was changed, added or removed by hand.
# Also lists the last recorded accesses to the folder (auditd key parthoffset_merged), when auditd is installed.
set -uo pipefail
R=/root/parthoffset_merged
cd "$R/current" || { echo "No live release"; exit 1; }
status=0
echo "Release: $(cat VERSION)"
if sha256sum --check --quiet MANIFEST.sha256; then
  echo "Files: unchanged"
else
  echo "Files: CHANGED since the pipeline built them"
  status=1
fi
# Files added by hand (not in the fingerprint; installed packages and the shared links aside)
extra="$(comm -13 <(cut -c67- MANIFEST.sha256 | sed 's|^\./||' | sort) \
  <(find backend web deploy -type f ! -path 'backend/node_modules/*' | sort))"
if [ -n "$extra" ]; then
  echo "Files ADDED by hand:"
  echo "$extra" | head -20
  status=1
fi
# The change log (auditd rules key parthoffset_merged): settings opened, release added / switched, config replaced.
# "node" opening the settings is the app starting; anything else (cat, cp, vi, ...) is a person.
L=/var/log/audit/audit.log
if [ -r "$L" ]; then
  echo "Last recorded actions (settings opened, release switched, config changed):"
  grep 'key="parthoffset_merged"' "$L" | grep '^type=SYSCALL' | tail -12 | while read -r line; do
    ts="$(echo "$line" | sed -E 's/.*msg=audit\(([0-9]+)\..*/\1/')"
    who="$(echo "$line" | grep -oE 'AUID="[^"]*"' | cut -d'"' -f2)"
    cmd="$(echo "$line" | grep -oE 'comm="[^"]*"' | cut -d'"' -f2)"
    echo "  $(TZ=Asia/Kolkata date -d "@$ts" '+%d %b %H:%M IST') by ${who:-?} using ${cmd:-?}"
  done
fi
exit $status
