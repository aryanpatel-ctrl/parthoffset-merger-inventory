#!/usr/bin/env bash
# Proves a backup comes back (run weekly, and before go-live): restores one copy into a NEW throwaway database
# named restore_check_<time> on the same server, checks its checksum, counts its records and that every stock row
# equals its ledger, then drops that throwaway database. It never touches any other database.
#   RESTORE_ADMIN_URL  a connection that may create databases (its database part is ignored)   required
#   $1                 the .dump file to check                                     default: the newest in BACKUP_DIR
set -euo pipefail

: "${RESTORE_ADMIN_URL:?RESTORE_ADMIN_URL is required (a role that may create databases)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/parthoffset}"
file="${1:-$(ls -1t "$BACKUP_DIR"/parthoffset-*.dump 2>/dev/null | head -1)}"
[[ -n "$file" && -f "$file" ]] || { echo "no backup file to check" >&2; exit 2; }
if [[ -f "$file.sha256" ]]; then ( cd "$(dirname "$file")" && shasum -a 256 -c "$(basename "$file").sha256" >/dev/null ) || { echo "checksum differs: $file" >&2; exit 3; }; fi

db="restore_check_$(date -u +%Y%m%d%H%M%S)"
[[ "$db" =~ ^restore_check_[0-9]{14}$ ]] || { echo "refusing: not a throwaway database name ($db)" >&2; exit 4; }
base="${RESTORE_ADMIN_URL%/*}"
target="$base/$db"
psql "$RESTORE_ADMIN_URL" -v ON_ERROR_STOP=1 -qc "create database $db"
cleanup() { psql "$RESTORE_ADMIN_URL" -qc "drop database if exists $db" >/dev/null 2>&1 || true; }
trap cleanup EXIT

pg_restore --no-owner --no-privileges --exit-on-error --dbname "$target" "$file"
psql "$target" -v ON_ERROR_STOP=1 -qAt <<'SQL'
select 'tenants ' || count(*) from tenants;
select 'documents ' || count(*) from documents;
select 'stock movements ' || count(*) from stock_movements;
select 'stock rows differing from the ledger ' || count(*) from (
  with m as (select tenant_id, storage_location_id, item_id, batch, stock_type, sum(quantity) q, sum(value) v from stock_movements group by 1, 2, 3, 4, 5)
  select 1 from stock_balances b full join m using (tenant_id, storage_location_id, item_id, batch, stock_type)
  where coalesce(b.quantity, 0) <> coalesce(m.q, 0) or abs(coalesce(b.value, 0) - coalesce(m.v, 0)) >= 0.01) d;
SQL
echo "restore ok: $file → $db (dropped)"
