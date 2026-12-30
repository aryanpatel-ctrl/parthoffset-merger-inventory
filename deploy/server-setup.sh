#!/usr/bin/env bash
# Once, as root on the server: the app's own user, its own Postgres, its settings with new random passwords, the
# service, nginx and the daily backup. Safe to run again: what is there already is kept. Touches no other app.
#   deploy/server-setup.sh "<public line of the deploy key>"
set -euo pipefail
. "$(dirname "$0")/target.sh"
KEY="${1:?public key line}"; [[ "$KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+ ]] || { echo "Not an ed25519 public key"; exit 2; }
unset NODE_OPTIONS
umask 077
id "$RUN_USER" >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /bin/bash "$RUN_USER"
install -d -m 755 -o "$RUN_USER" -g "$RUN_USER" "$APP" "$APP/releases"
install -d -m 700 -o "$RUN_USER" -g "$RUN_USER" "$APP/shared" "$APP/shared/files" "$APP/shared/whatsapp-session" "$APP/shared/chrome-home" "$APP/.ssh"
install -d -m 700 -o root -g root "$APP/backups"
echo "restrict $KEY" > "$APP/.ssh/authorized_keys"; chown "$RUN_USER:" "$APP/.ssh/authorized_keys"; chmod 600 "$APP/.ssh/authorized_keys"
command -v gs >/dev/null || { export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l; apt-get install -y -q --no-install-recommends ghostscript >/dev/null; }
# WhatsApp Web runs in a hidden Chrome
command -v google-chrome-stable >/dev/null || {
  D="$(mktemp -d)"; chmod 755 "$D"; curl -fsSL -o "$D/chrome.deb" https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb; chmod 644 "$D/chrome.deb"
  DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l apt-get install -y -q --no-install-recommends "$D/chrome.deb" >/dev/null; rm -rf "$D"
}

# ---- its own Postgres: only this machine can reach it
if [ ! -f "$APP/shared/.env" ]; then
  PGPASS="$(openssl rand -hex 24)"; APPPASS="$(openssl rand -hex 24)"
  cat > "$APP/shared/migrate.env" <<EOF
MIGRATION_DATABASE_URL=postgres://postgres:$PGPASS@127.0.0.1:$DB_PORT/parthoffset
APP_DB_ROLE=parthoffset_platform_app
EOF
  cat > "$APP/shared/.env" <<EOF
NODE_ENV=production
PORT=$API_PORT
DEFAULT_TENANT_CODE=parth
DATABASE_URL=postgres://parthoffset_platform_app:$APPPASS@127.0.0.1:$DB_PORT/parthoffset
JWT_SECRET=$(openssl rand -hex 48)
PUBLIC_APP_URL=https://$HOST
CORS_ORIGINS=https://$HOST
TRUST_PROXY=loopback
FILE_STORAGE=disk
FILE_STORAGE_DIR=$APP/shared/files
SCHEDULER=false
MAIL_TRANSPORT=disabled
WHATSAPP_ENABLED=true
WHATSAPP_TRANSPORT=web
WHATSAPP_WEB_SESSION_DIR=$APP/shared/whatsapp-session
WHATSAPP_WEB_CHROME_PATH=/usr/bin/google-chrome-stable
XDG_CONFIG_HOME=$APP/shared/chrome-home
XDG_CACHE_HOME=$APP/shared/chrome-home
EOF
  chown "$RUN_USER:" "$APP/shared/.env" "$APP/shared/migrate.env"; chmod 600 "$APP/shared/.env" "$APP/shared/migrate.env"
  if docker inspect "$NAME-db" >/dev/null 2>&1; then echo "!! $NAME-db exists but its settings do not"; exit 1; fi
  F="$(mktemp)"; echo "POSTGRES_PASSWORD=$PGPASS" > "$F"
  docker run -d --name "$NAME-db" --restart unless-stopped --memory 1g --env-file "$F" -e POSTGRES_DB=parthoffset \
    -p "127.0.0.1:$DB_PORT:5432" -v "$NAME-pgdata:/var/lib/postgresql/data" postgres:16-bullseye >/dev/null
  rm -f "$F"
  for _ in $(seq 1 30); do docker exec "$NAME-db" pg_isready -h 127.0.0.1 -U postgres -d parthoffset >/dev/null 2>&1 && break; sleep 1; done
  docker exec -i "$NAME-db" psql -q -v ON_ERROR_STOP=1 -U postgres -d parthoffset <<EOF
create role parthoffset_platform_app login nosuperuser nobypassrls nocreatedb nocreaterole password '$APPPASS';
revoke connect on database parthoffset from public;
grant connect on database parthoffset to parthoffset_platform_app;
EOF
fi

# ---- the only things the app's user may do as root
cat > "/usr/local/sbin/$NAME-ctl" <<EOF
#!/bin/bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
case "\${1:-}" in
  restart) systemctl restart $NAME-api ;;
  status)  systemctl --no-pager status $NAME-api ;;
  logs)    journalctl -u $NAME-api -n 60 --no-pager ;;
  backup)
    n="\${2:-daily-\$(date +%F)}"; [[ "\$n" =~ ^[A-Za-z0-9._-]+\$ ]] || exit 2
    umask 077; docker exec $NAME-db pg_dump -U postgres -Fc parthoffset > "$APP/backups/.\$n.part"
    mv "$APP/backups/.\$n.part" "$APP/backups/\$n.dump"
    { ls -1t $APP/backups/daily-*.dump 2>/dev/null || true; } | tail -n +8 | xargs -r rm -f
    { ls -1t $APP/backups/before-*.dump 2>/dev/null || true; } | tail -n +6 | xargs -r rm -f
    echo "backup \$n.dump \$(du -h "$APP/backups/\$n.dump" | cut -f1)" ;;
  *) echo "restart | status | logs | backup [name]"; exit 2 ;;
esac
EOF
chmod 755 "/usr/local/sbin/$NAME-ctl"
echo "$RUN_USER ALL=(root) NOPASSWD: /usr/local/sbin/$NAME-ctl" > "/etc/sudoers.d/$NAME"; chmod 440 "/etc/sudoers.d/$NAME"; visudo -cqf "/etc/sudoers.d/$NAME"

cat > "/etc/systemd/system/$NAME-api.service" <<EOF
[Unit]
Description=ParthOffset platform ($NAME)
After=network-online.target docker.service
[Service]
User=$RUN_USER
EnvironmentFile=$APP/shared/.env
UnsetEnvironment=NODE_OPTIONS
WorkingDirectory=$APP/current/backend
ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=3
MemoryMax=2G
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$APP/shared
[Install]
WantedBy=multi-user.target
EOF
cat > "/etc/systemd/system/$NAME-backup.service" <<EOF
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/$NAME-ctl backup
EOF
cat > "/etc/systemd/system/$NAME-backup.timer" <<EOF
[Timer]
OnCalendar=*-*-* 20:30:00
Persistent=true
[Install]
WantedBy=timers.target
EOF
chmod 644 /etc/systemd/system/$NAME-*
systemctl daemon-reload; systemctl enable -q "$NAME-api"; systemctl enable -q --now "$NAME-backup.timer"

# ---- nginx: one address, the built screens and the API behind it (certbot adds the https parts)
SITE="/etc/nginx/sites-available/$NAME"
if [ ! -f "$SITE" ]; then
  cat > "$SITE" <<EOF
server {
    listen 80;
    server_name $HOST;
    root $APP/current/web;
    index index.html;
    client_max_body_size 100M;
    gzip on; gzip_vary on; gzip_proxied any; gzip_comp_level 5; gzip_min_length 1024;
    gzip_types application/json application/javascript text/javascript text/css image/svg+xml application/manifest+json;
    add_header X-Robots-Tag "noindex, nofollow" always;
    location ~ ^/(compat|api|uploads|webhooks|health)(/|\$) {
        proxy_pass http://127.0.0.1:$API_PORT;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
    }
    location ~ /\\.(?!well-known/) { return 404; }
    location /assets/ { expires 30d; try_files \$uri =404; }
    location / { try_files \$uri /index.html; add_header Cache-Control "no-cache"; }
}
EOF
  chmod 644 "$SITE"; ln -s "$SITE" "/etc/nginx/sites-enabled/$NAME"
  nginx -t 2>/dev/null || { rm -f "/etc/nginx/sites-enabled/$NAME" "$SITE"; echo "!! nginx refused the site; taken off again"; exit 1; }
  systemctl reload nginx
fi
echo "✅ server ready: $NAME"
