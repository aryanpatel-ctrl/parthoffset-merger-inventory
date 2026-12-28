#!/usr/bin/env bash
# Uploads release-<version>.tgz and puts it live. Usage: SSH_KEY_FILE=<key> deploy/send-release.sh <version>
set -euo pipefail
cd "$(dirname "$0")/.."; . deploy/target.sh
V="${1:?version}"; [[ "$V" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "Not a version: $V"; exit 2; }
S=(ssh -i "${SSH_KEY_FILE:?}" -o IdentitiesOnly=yes -o BatchMode=yes -o ForwardAgent=no -o StrictHostKeyChecking=yes ${KNOWN_HOSTS_FILE:+-o UserKnownHostsFile="$KNOWN_HOSTS_FILE"} "$RUN_USER@$SERVER_IP")
# The same version again (a run started a second time): nothing to do
if [ "$("${S[@]}" "readlink -f $APP/current || true")" = "$APP/releases/$V" ]; then echo "$V is already live"; exit 0; fi
"${S[@]}" "set -e; D=$APP/releases/$V; rm -rf \"\$D\"; mkdir -p \"\$D\"; tar -xzf - -C \"\$D\"" < "release-$V.tgz"
"${S[@]}" "bash $APP/releases/$V/deploy/activate.sh $V"
