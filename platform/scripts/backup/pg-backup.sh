#!/usr/bin/env bash
# The platform database's backup (run daily by cron on the server, e.g. 02:30):
#   BACKUP_DATABASE_URL  the database to back up (a role that may read every table: the owner)   required
#   BACKUP_DIR           where the copies are kept                                   default /var/backups/parthoffset
#   KEEP_DAYS            copies older than this are removed                          default 14
# One compressed copy (pg_dump custom format) per run, named by the time; checked readable (its table of contents)
# and given a SHA-256 next to it. Any failure ends with a non-zero exit (cron's mail / the log shows it); a copy
# that fails its check is removed, never kept as if good.
set -euo pipefail

: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required (the database to back up)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/parthoffset}"
KEEP_DAYS="${KEEP_DAYS:-14}"
[[ "$KEEP_DAYS" =~ ^[0-9]+$ ]] || { echo "KEEP_DAYS must be a whole number of days" >&2; exit 2; }

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
stamp="$(date -u +%Y%m%d-%H%M%S)"
file="$BACKUP_DIR/parthoffset-$stamp.dump"
tmp="$file.part"

trap 'rm -f "$tmp"' EXIT
pg_dump --format=custom --compress=6 --no-owner --no-privileges --file "$tmp" "$BACKUP_DATABASE_URL"
# Readable: its table of contents lists, and it holds the platform's tables
toc="$(pg_restore --list "$tmp")"
grep -q "TABLE DATA public documents" <<<"$toc" || { echo "backup check failed: no documents table data in $tmp" >&2; exit 3; }
mv "$tmp" "$file"
trap - EXIT
chmod 600 "$file"
( cd "$BACKUP_DIR" && shasum -a 256 "$(basename "$file")" > "$(basename "$file").sha256" )

# Old copies out (only this script's own files)
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'parthoffset-*.dump' -o -name 'parthoffset-*.dump.sha256' \) -mtime +"$KEEP_DAYS" -print -delete

echo "backup ok: $file ($(du -h "$file" | cut -f1))"
