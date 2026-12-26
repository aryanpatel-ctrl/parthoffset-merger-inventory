# The ParthOffset platform on the live server (owner 2026-11-20)

Server `root@147.79.66.182` (shared with other apps: nothing outside these is touched):

| What | Where |
|---|---|
| App folder | `/root/new_parth_offset` (`releases/<version>`, `current` → the live one, `shared/`) |
| Settings | `/root/new_parth_offset/shared/.env` (root only, 600; never in git) |
| Files (attachments, logos) | `/root/new_parth_offset/shared/files` |
| Database | Docker `po-platform-db` (Postgres 16) on `127.0.0.1:5438`, data in the volume `po-platform-pgdata` |
| API | PM2 `po-platform-api` on port 4130 → https://newerpapi.parthoffset.shridaay.com |
| Screens | PM2 `po-platform-web` on port 3130 → https://newerp.parthoffset.shridaay.com |
| nginx | `/etc/nginx/sites-enabled/new-parth-offset` (certbot certificates) |

## Deploy (GitHub Actions, `.github/workflows/production.yml`)
- Push any branch: nothing (the workflow runs on tags and by hand only).
- Push a tag `deploy-<anything>` (or Actions → Production → Run workflow → deploy): it builds the release (compiled backend
  with its migrations, the built screens, these scripts, a fingerprint of every file), uploads it to `releases/<version>`
  and runs `activate.sh`: packages, migrations, switch `current`, restart, health check; back to the previous release when
  the check fails.
- `restart-<anything>`: start again. `verify-<anything>` (and daily): is the live code exactly what was built?

Secrets (GitHub → Settings → Secrets → Actions): `PLATFORM_SSH_KEY` (a deploy key whose public line is in the
server's `/root/.ssh/authorized_keys`), `PLATFORM_KNOWN_HOSTS` (`ssh-keyscan -t ed25519 147.79.66.182`).

## WhatsApp by QR (WhatsApp Web)
In `shared/.env`: `WHATSAPP_ENABLED=true`, `WHATSAPP_TRANSPORT=web`, `PUBLIC_APP_URL=https://newerp.parthoffset.shridaay.com`.
The server needs Google Chrome or Chromium; if the API cannot start it, set `WHATSAPP_WEB_CHROME_PATH` to its full path. `WHATSAPP_MAX_PER_DAY` stops WhatsApp messages after that many in 24 hours (the email goes instead); not set, there is no such limit.
Restart, then scan the QR from the WhatsApp icon in the top bar. The login is kept in `shared/whatsapp-session`
(set by `run-api.sh`), so updates do not log it out.

## By hand on the server
- Logs: `pm2 logs po-platform-api`
- Backup: `docker exec po-platform-db pg_dump -U postgres -Fc parthoffset > /root/new_parth_offset/backups/$(date +%F).dump`
