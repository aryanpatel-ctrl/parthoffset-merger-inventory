#!/usr/bin/env bash
# On the server, as root, once: newerp-uat's data and program files are sent compressed, and over HTTP/2 (all a page's
# requests at the same time, not six by six) (owner 2026-12-30, 2026-12-31). Only this site's own file is changed; it is
# kept beside its copy before, and put back when nginx does not accept it. Run again, it only adds what is not there.
# Usage from a computer: ssh root@<server> 'bash -s' < deploy/compression.sh
set -euo pipefail
SITE=/etc/nginx/sites-available/newerp-uat; BEFORE=/root/newerp-uat.nginx-before-compression
[ -f "$SITE" ] || { echo "!! $SITE is not there"; exit 1; }
nginx -t 2>/dev/null || { echo "!! nginx has an error already, before this change: nothing done"; exit 1; }
ZIP=yes; H2=yes
if grep -q 'gzip_types' "$SITE"; then ZIP=no; fi
if grep -qE '^ *http2 on;|listen .*http2' "$SITE"; then H2=no; fi
if [ "$ZIP$H2" = nono ]; then echo "✅ compression and HTTP/2 are on already"; exit 0; fi
cp -p "$SITE" "$BEFORE"
if [ "$H2" = yes ]; then sed -i '0,/^ *client_max_body_size .*;/s//&\n    http2 on;/' "$SITE"; fi
if [ "$ZIP" = yes ]; then sed -i '0,/^ *client_max_body_size .*;/s//&\n    gzip on; gzip_vary on; gzip_proxied any; gzip_comp_level 5; gzip_min_length 1024;\n    gzip_types application\/json application\/javascript text\/javascript text\/css image\/svg+xml application\/manifest+json;/' "$SITE"; fi
if grep -q 'gzip_types' "$SITE" && grep -qE '^ *http2 on;|listen .*http2' "$SITE" && nginx -t 2>/dev/null; then systemctl reload nginx; echo "✅ compression and HTTP/2 are on for newerp-uat"
else cp -p "$BEFORE" "$SITE"; echo "!! nginx refused it: the file is as it was"; exit 1; fi
