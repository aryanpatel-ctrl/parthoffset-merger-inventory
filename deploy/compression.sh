#!/usr/bin/env bash
# On the server, as root, once: newerp-uat's data and program files are sent compressed (owner 2026-12-30). Only this
# site's own file is changed; it is kept beside its copy before, and put back when nginx does not accept it.
# Usage from a computer: ssh root@<server> 'bash -s' < deploy/compression.sh
set -euo pipefail
SITE=/etc/nginx/sites-available/newerp-uat; BEFORE=/root/newerp-uat.nginx-before-compression
[ -f "$SITE" ] || { echo "!! $SITE is not there"; exit 1; }
if grep -q 'gzip_types' "$SITE"; then echo "✅ compression is on already"; exit 0; fi
nginx -t 2>/dev/null || { echo "!! nginx has an error already, before this change: nothing done"; exit 1; }
cp -p "$SITE" "$BEFORE"
sed -i '0,/^ *client_max_body_size .*;/s//&\n    gzip on; gzip_vary on; gzip_proxied any; gzip_comp_level 5; gzip_min_length 1024;\n    gzip_types application\/json application\/javascript text\/javascript text\/css image\/svg+xml application\/manifest+json;/' "$SITE"
if grep -q 'gzip_types' "$SITE" && nginx -t 2>/dev/null; then systemctl reload nginx; echo "✅ compression is on for newerp-uat"
else cp -p "$BEFORE" "$SITE"; echo "!! nginx refused it: the file is as it was"; exit 1; fi
