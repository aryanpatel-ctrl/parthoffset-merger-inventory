# Deploying parthoffset_merged

The merged ParthOffset ERP (the team's main code + the inventory module) runs as its own app on 147.79.66.182:

| | |
|---|---|
| Folder | `/root/parthoffset_merged` (releases/, shared/, its own pm2 in `.pm2`) |
| Website | `https://mergeerp.parthoffset.shridaay.com` → pm2 `merged-parth-web`, 127.0.0.1:3120 |
| API | `https://mergeerpapi.parthoffset.shridaay.com` → pm2 `merged-parth-backend`, 127.0.0.1:4120 |
| Database | `parthoffset_merged_test` (new test database on the same cluster; the API refuses any other) |

Nothing else on the server is touched: the factory's apps, the current test app (`/root/new_parth_offset`) and their
pm2 processes stay as they are. The team's inbox reader is off here (`DISABLE_EMAIL_POLLER`), and so is WhatsApp
(`WHATSAPP_ENABLED: 'false'` in `deploy/ecosystem.config.js`; set `'true'` and deploy to turn it on).

Needs on this Mac: `~/.ssh/new_parth_deploy` (deploy key) and `~/.ssh/new_parth_env.key` (settings key).
Deploys run from this Mac (GitHub Actions is not used for this app).

## First time

1. DNS: A records `mergeerp.parthoffset.shridaay.com` and `mergeerpapi.parthoffset.shridaay.com` → `147.79.66.182`.
2. Settings (once): `bash deploy/new-settings.sh`
   Makes `/root/parthoffset_merged/shared/.env.enc` from the current test app's settings, in memory on the server:
   new database name, new addresses, new login secrets, inbox reader off. Prints only the names it changed.
3. Deploy: `bash deploy/deploy-from-mac.sh` (from branch `main`, clean working tree).
   Builds from a clean clone with `npm ci`, uploads, starts, checks database and release on `/health`, rolls back on
   any failure.
4. Test data (once, into the empty database):
   `bash deploy/deploy-from-mac.sh run scripts/seed-live-test.js --db=parthoffset_merged_test` (dry run), then
   `bash deploy/deploy-from-mac.sh run scripts/seed-live-test.js --db=parthoffset_merged_test --apply --confirm=parthoffset_merged_test`
   Logins `store` / `approver`, password `Demo@1234`.
5. Web addresses + HTTPS (once DNS answers): install `deploy/nginx-parthoffset-merged.conf` as
   `/etc/nginx/sites-enabled/parthoffset-merged`, `nginx -t`, reload nginx, then
   `certbot --nginx -d mergeerp.parthoffset.shridaay.com -d mergeerpapi.parthoffset.shridaay.com`.

## Later

- New version: commit on `main`, then `bash deploy/deploy-from-mac.sh`
- Start again (after a server reboot): `bash deploy/deploy-from-mac.sh restart`
- Is the live code what was built: `bash deploy/deploy-from-mac.sh verify`
- A maintenance script with the server's settings: `bash deploy/deploy-from-mac.sh run scripts/<script>.js [args]`
  (database scripts do a dry run unless given `--apply --confirm=parthoffset_merged_test`)
