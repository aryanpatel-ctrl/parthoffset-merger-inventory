#!/usr/bin/env bash
# Builds release-<version>.tgz: compiled backend with its migrations and packages, the built screens, these scripts and
# a fingerprint of every file. Nothing is installed or built on the server. Usage: deploy/build-release.sh <version>
set -euo pipefail
cd "$(dirname "$0")/.."; . deploy/target.sh
V="${1:?version}"; OUT="$(mktemp -d)"; trap 'rm -rf "$OUT"' EXIT
chmod 755 "$OUT"   # nginx reads the screens
mkdir -p "$OUT/backend"
cp -R backend/drizzle backend/package.json backend/package-lock.json "$OUT/backend/"
# The three slow parts side by side
(cd backend && npx tsc -p tsconfig.build.json --outDir "$OUT/backend/dist") & A=$!
(cd "$OUT/backend" && PUPPETEER_SKIP_DOWNLOAD=true npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error) & B=$!
(cd frontend && VITE_SERVER_URL="https://$HOST/compat/admin" VITE_PHOTO_URL="https://$HOST/uploads" npx vite build --outDir "$OUT/web" --emptyOutDir --logLevel error) & C=$!
wait $A; wait $B; wait $C
# A package with a compiled part would only run on the kind of computer it was built on
if find "$OUT/backend/node_modules" -name '*.node' | grep -q .; then echo "!! a package has a compiled part: build this release on Linux"; exit 1; fi
find "$OUT/web" -name '*.map' -delete
rm -rf "$OUT/web/demo"
# The screens must call the real address, never this computer
if grep -rqE 'https?://(localhost|127\.0\.0\.1):[0-9]+/(compat|admin|uploads)' "$OUT/web"; then echo "!! the screens still call localhost"; exit 1; fi
grep -rq "https://$HOST/compat/admin" "$OUT/web" || { echo "!! the screens do not call https://$HOST"; exit 1; }
mkdir "$OUT/deploy"; cp deploy/*.sh "$OUT/deploy/"
echo "$V" > "$OUT/VERSION"
(cd "$OUT" && find backend web deploy VERSION -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 > MANIFEST.sha256)
X=(); tar --version | grep -q bsdtar && X=(--no-xattrs --no-mac-metadata)
tar ${X[@]+"${X[@]}"} -czf "release-$V.tgz" -C "$OUT" .
echo "release-$V.tgz $(du -h "release-$V.tgz" | cut -f1)"
