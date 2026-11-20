#!/usr/bin/env bash
# The API as PM2 runs it: the settings from shared/.env, the live release's compiled backend
set -euo pipefail
APP=/root/new_parth_offset
set -a
. "$APP/shared/.env"
set +a
exec node "$APP/current/backend/dist/main.js"
