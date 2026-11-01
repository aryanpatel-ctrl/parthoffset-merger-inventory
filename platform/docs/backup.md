# Backups of the platform database

Two scripts in `scripts/backup/`, run by cron on the server where PostgreSQL runs. Nothing here runs by itself
until the cron lines below are added.

## Daily backup — `pg-backup.sh`

One compressed copy (pg_dump custom format) per run, named by the time, kept 14 days by default.

| Variable | Meaning | Default |
|---|---|---|
| `BACKUP_DATABASE_URL` | the database to back up (its owner role) | required |
| `BACKUP_DIR` | where the copies are kept (made `700`; each copy `600`) | `/var/backups/parthoffset` |
| `KEEP_DAYS` | copies older than this are removed | `14` |

Each copy is checked readable (its table of contents must hold the platform's tables) before it is kept, and gets a
SHA-256 file next to it. Any failure exits non-zero, so cron's mail or the log shows it; a copy that fails its check
is removed, never kept as if good.

## Weekly restore check — `pg-restore-check.sh`

Proves a copy comes back: restores it into a new throwaway database `restore_check_<time>`, checks its checksum,
counts tenants, documents and stock movements, checks every stock row against its ledger, then drops that
throwaway database. It never touches any other database.

| Variable / argument | Meaning |
|---|---|
| `RESTORE_ADMIN_URL` | a role that may create databases on the same server (required) |
| `$1` | the copy to check; the newest in `BACKUP_DIR` when not given |

## Cron (on the server, as the postgres or app user)

```
30 2 * * *  BACKUP_DATABASE_URL=… BACKUP_DIR=/var/backups/parthoffset /path/platform/scripts/backup/pg-backup.sh >> /var/log/parthoffset-backup.log 2>&1
0 4 * * 0   RESTORE_ADMIN_URL=… BACKUP_DIR=/var/backups/parthoffset /path/platform/scripts/backup/pg-restore-check.sh >> /var/log/parthoffset-backup.log 2>&1
```

Keep a copy off the server too (another disk or machine): a backup on the same disk as the database does not survive
the disk.

## Restoring for real

1. Stop the platform (`pm2 stop …`) so nothing writes meanwhile.
2. Check the copy first: `pg-restore-check.sh <file>`.
3. Restore into a new database, check it, then point the platform's `DATABASE_URL` at it and start it again.
   Never restore over the live database in place.

Tested locally on a throwaway database (2026-11-01): backup made and checked; restore check passed and dropped its
database; a damaged copy refused ("checksum differs", exit 3).
