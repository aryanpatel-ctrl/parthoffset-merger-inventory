#!/usr/bin/env bash
# Deploy parthoffset_merged from this Mac with exactly the pipeline's steps (.github/workflows/production.yml), for
# when GitHub Actions cannot run. Deploys the committed HEAD of the branch "main" (a clean working tree only),
# built from a fresh clone of that commit with its own npm ci (never this folder's node_modules or .env files).
#
#   bash deploy/deploy-from-mac.sh            build + upload + put live (health check, rollback on failure)
#   bash deploy/deploy-from-mac.sh restart    start the app again (e.g. after a server reboot)
#   bash deploy/deploy-from-mac.sh verify     is the live code exactly what was built? + the change log
#   bash deploy/deploy-from-mac.sh run scripts/<script>.js [arguments]
#                                             a maintenance script on the server with the encrypted settings, e.g.
#                                             run scripts/seed-live-test.js --db=parthoffset_merged_test   (dry run)
#
# Needs: ~/.ssh/new_parth_deploy (the deploy key) and ~/.ssh/new_parth_env.key (the settings key; the same key as the
# first test app on this server). Run the tests first (cd backend && npx jest --forceExit): this script does not.
# One-time server setup (folders, settings, nginx, certificate): deploy/SETUP.md.
set -euo pipefail
SERVER=root@147.79.66.182
APP=/root/parthoffset_merged
API_URL="${API_URL:-https://mergeerpapi.parthoffset.shridaay.com}"
KEY_FILE="$HOME/.ssh/new_parth_env.key"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ssh_() { ssh -i "$HOME/.ssh/new_parth_deploy" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=15 "$SERVER" "$@"; }
key_() { tr -d '\n' < "$KEY_FILE"; echo; }

case "${1:-deploy}" in
  restart) key_ | ssh_ "bash $APP/current/deploy/restart.sh"; exit ;;
  verify) ssh_ "bash $APP/current/deploy/verify.sh"; exit ;;
  run)
    shift
    [ $# -ge 1 ] || { echo "Usage: $0 run scripts/<script>.js [arguments]"; exit 2; }
    # The key goes over ssh on stdin, never on a command line; the settings are decrypted in memory on the server
    key_ | ssh_ "read -r ENV_KEY && export ENV_KEY && cd $APP/current/backend && node scripts/run-encrypted.js $(printf '%q ' "$@")"
    exit ;;
  deploy) ;;
  *) echo "Usage: $0 [deploy|restart|verify|run]"; exit 2 ;;
esac

cd "$ROOT"
[ "$(git branch --show-current)" = "main" ] || { echo "Deploy from the branch main"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit first: the working tree is not clean (changed or untracked files)"; exit 1; }
SHA="$(git rev-parse HEAD)"
V="$(git rev-parse --short HEAD)"
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
SRC="$WORK/src"
REL="$WORK/release"

# The live release is never uploaded over: its files would be replaced under the running app, and "previous" would be
# the same release, so a failure could not be rolled back. Starting it again is "restart".
if [ "$(ssh_ "readlink $APP/current || true")" = "$APP/releases/$V" ]; then
  echo "$V is already live. To start it again: bash deploy/deploy-from-mac.sh restart"
  exit 1
fi

echo "Building $V from a clean copy of the commit"
# Built as the pipeline builds it: from the committed files only (a clone of HEAD, no git-ignored frontend/.env), with
# packages installed fresh from the lock files (npm ci), not this folder's node_modules
git clone --quiet "$ROOT" "$SRC"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$SHA" ] || { echo "The clean copy is not at $V: stopped"; exit 1; }
# The pipeline builds with Node 20; another Node here can still give a slightly different website build
[ "$(node -p 'process.versions.node.split(".")[0]')" = 20 ] || echo "Note: building with Node $(node -v); the pipeline uses Node 20"
(cd "$SRC/backend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null)
(cd "$SRC/frontend" && npm ci --no-audit --no-fund --loglevel=error >/dev/null)
node "$SRC/backend/scripts/build-release.js" "$REL/backend" >/dev/null
# Only the VITE_ values set here reach the website (as in the pipeline): any VITE_* of this shell is dropped
UNSET_VITE="$(env | sed -n 's/^\(VITE_[A-Za-z0-9_]*\)=.*/-u \1/p' | tr '\n' ' ')"
# shellcheck disable=SC2086
(cd "$SRC/frontend" && env $UNSET_VITE VITE_SERVER_URL="$API_URL/admin" VITE_PHOTO_URL="$API_URL/uploads" npx vite build --outDir "$REL/web" --emptyOutDir >/dev/null 2>&1)
find "$REL/web" -name '*.map' -delete
cp -R "$SRC/deploy" "$REL/deploy"
echo "$V" > "$REL/VERSION"
(cd "$REL" && find backend web deploy -type f -print0 | sort -z | xargs -0 shasum -a 256 > MANIFEST.sha256)
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf "$WORK/release.tgz" -C "$REL" .

echo "Uploading into $APP/releases/$V"
# Unpacked into a temporary folder next to it and moved into place only when complete: a dropped upload leaves no
# half-unpacked release. The live release is checked again right before the old folder of this version is replaced.
ssh_ "set -e; D=$APP/releases/$V; T=\$(mktemp -d \"\$D.tmp-XXXXXX\"); trap 'rm -rf \"\$T\"' EXIT; chmod 755 \"\$T\"; tar -xzf - -C \"\$T\"; [ \"\$(readlink $APP/current || true)\" != \"\$D\" ] || { echo \"$V is live: not replaced\"; exit 1; }; rm -rf \"\$D\"; mv \"\$T\" \"\$D\"" < "$WORK/release.tgz"
echo "Putting it live"
key_ | ssh_ "bash $APP/releases/$V/deploy/activate.sh $V" 2>&1 | grep -v 'Failed to connect'
