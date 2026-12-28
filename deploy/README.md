# newerp-uat: the ParthOffset platform on its server (owner 2026-12-28)

`deploy/target.sh` says where: https://newerp-uat.parthoffset.com on 187.53.132.194. The server is shared with
other apps: nothing outside these is touched. The old live server (147.79.66.182) is no longer used by anything here.

| What | Where |
|---|---|
| App folder | `/srv/newerp-uat` (`releases/<version>`, `current` → the live one, `shared/`, `backups/`) |
| Runs as | its own user `newerpuat` (not root), service `newerp-uat-api` (systemd), API on 127.0.0.1:4140 behind nginx |
| Settings | `/srv/newerp-uat/shared/.env` and `migrate.env` (600; passwords made on the server, never in git) |
| Files | `/srv/newerp-uat/shared/files` |
| Database | its own Postgres 16, Docker `newerp-uat-db`, only on 127.0.0.1:5441, volume `newerp-uat-pgdata` |
| Screens | nginx site `newerp-uat`: the built screens, and `/compat /api /uploads /webhooks /health` to the API |
| Backups | `newerp-uat-ctl backup`: every day 02:00 IST (last 7) and before every deploy (last 5), in `backups/` on the same server |

Email is off in `.env`. WhatsApp is on (linked by QR code from the icon in the top bar; no allowed list and no daily limit), so
messages reach real suppliers.

## Deploy
Every release is built away from the server, with its packages and a fingerprint. On the server `activate.sh` checks the
fingerprint, takes a backup, runs the migrations, switches `current`, restarts, and checks the API and the screens; if
either fails it goes back to the release before.

- **GitHub:** merge into `main` (`production.yml`: every test, build, deploy; a red test stops it). A tag `deploy-<anything>` does the same from any commit. `restart-<anything>`, `verify-<anything>` (also daily).
  Secrets: `NEWERP_UAT_SSH_KEY`, `NEWERP_UAT_KNOWN_HOSTS`.
- **From a computer** (when GitHub cannot run): run the tests, then
  `deploy/build-release.sh <version>` and `SSH_KEY_FILE=~/.ssh/newerp_uat_deploy deploy/send-release.sh <version>`.

## A new server
1. DNS: an A record for the address in `target.sh` to the server's IP.
2. As root: `deploy/server-setup.sh "<public line of the deploy key>"` (with `target.sh` beside it).
3. Deploy a release, then `certbot --nginx -d <address> --redirect`.

## By hand on the server
- `newerp-uat-ctl status | logs | restart | backup <name>` (as root)
- Put a backup back: stop `newerp-uat-api`, then `docker exec -i newerp-uat-db pg_restore -U postgres -d parthoffset --clean --if-exists < backups/<name>.dump`, start it again.
