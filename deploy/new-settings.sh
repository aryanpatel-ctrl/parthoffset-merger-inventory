#!/usr/bin/env bash
# One time, before the first deploy of parthoffset_merged: makes its encrypted settings
# /root/parthoffset_merged/shared/.env.enc from the current test app's (/root/new_parth_offset/shared/.env.enc),
# decrypted only in memory on the server (deploy/new-settings.js says what changes). The settings key goes over ssh on
# stdin, never on a command line; nothing is printed but the names of the settings that changed.
#
#   bash deploy/new-settings.sh
#
# Needs: ~/.ssh/new_parth_deploy (the deploy key) and ~/.ssh/new_parth_env.key (the settings key, the same for both
# apps). Refuses when the new settings file already exists.
set -euo pipefail
SERVER=root@147.79.66.182
FROM=/root/new_parth_offset
TO=/root/parthoffset_merged
KEY_FILE="$HOME/.ssh/new_parth_env.key"
HERE="$(cd "$(dirname "$0")" && pwd)"
ssh_() { ssh -i "$HOME/.ssh/new_parth_deploy" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 "$SERVER" "$@"; }

[ -f "$KEY_FILE" ] || { echo "The settings key $KEY_FILE is missing"; exit 1; }
# stdin: the key (first line), then the program; node runs in the current test app's backend (env-crypt, dotenv)
{ tr -d '\n' < "$KEY_FILE"; echo; cat "$HERE/new-settings.js"; } | ssh_ "set -e
read -r ENV_KEY
export ENV_KEY
mkdir -p $TO/releases $TO/shared/uploads $TO/shared/logs/core
cd $FROM/current/backend
FROM_FILE=$FROM/shared/.env.enc TO_FILE=$TO/shared/.env.enc node -"
