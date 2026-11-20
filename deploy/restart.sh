#!/usr/bin/env bash
# Starts the live release again (after a server reboot PM2's saved list does it by itself)
set -euo pipefail
pm2 startOrReload /root/new_parth_offset/current/deploy/ecosystem.config.js --update-env
pm2 save >/dev/null
echo "✅ restarted $(cat /root/new_parth_offset/current/VERSION)"
