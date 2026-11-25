#!/usr/bin/env bash
# Gives the admin portal (a separate repo with its own backend) its own corner of
# this Droplet: Linux user `atelier-admin` with SSH-key login (no root, no sudo),
# /srv/atelier-admin, pm2 started on boot, and https://<host> -> 127.0.0.1:3000
# through Caddy. Safe to re-run (e.g. to add another key). See README.md.
#
# Run on the server as root, with the colleague's PUBLIC key in a file:
#   bash add-admin.sh /root/colleague.pub [host]
set -euo pipefail

KEY_FILE="${1:?usage: add-admin.sh <public-key-file> [host]}"
HOST="${2:-admin-api.atelierbyquasar.in}"
APP_USER=atelier-admin
APP_DIR=/srv/atelier-admin
PORT=3000
API_USER=atelier

[ -f "$KEY_FILE" ] || { echo "No file $KEY_FILE" >&2; exit 1; }
PUBKEY="$(tr -d '\r' < "$KEY_FILE" | grep -m1 -E '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9]+) ' || true)"
[ -n "$PUBKEY" ] || { echo "$KEY_FILE has no public key line (it should start with ssh-ed25519). Never use the private key." >&2; exit 1; }

echo "== memory"
free -h
AVAIL_MB="$(free -m | awk '/^Mem:/ {print $7}')"
if [ "$AVAIL_MB" -lt 400 ] && [ "${FORCE:-}" != 1 ]; then
  echo "Only ${AVAIL_MB} MB available. Resize the Droplet to 2 GB first (or re-run with FORCE=1)." >&2
  exit 1
fi

echo "== port $PORT"
if ! id -u "$APP_USER" >/dev/null 2>&1 && ss -ltn "sport = :$PORT" | grep -q LISTEN; then
  echo "Port $PORT is already in use on this server; pick another port." >&2
  exit 1
fi

echo "== user $APP_USER and $APP_DIR"
id -u "$APP_USER" >/dev/null 2>&1 || useradd --create-home --shell /bin/bash "$APP_USER"
usermod -p '*' "$APP_USER"   # no password login; SSH keys still work
chmod 750 "/home/$API_USER" "/home/$APP_USER"
mkdir -p "$APP_DIR/releases" "$APP_DIR/shared"
[ -f "$APP_DIR/shared/.env" ] || install -m 600 /dev/null "$APP_DIR/shared/.env"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 600 "$APP_DIR/shared/.env"

echo "== SSH key"
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "/home/$APP_USER/.ssh"
AUTH="/home/$APP_USER/.ssh/authorized_keys"
touch "$AUTH"
grep -qxF "$PUBKEY" "$AUTH" || echo "$PUBKEY" >> "$AUTH"
chown "$APP_USER:$APP_USER" "$AUTH"
chmod 600 "$AUTH"

echo "== pm2 on boot, with log rotation"
pm2 startup systemd -u "$APP_USER" --hp "/home/$APP_USER" >/dev/null
systemctl start "pm2-$APP_USER"
sudo -u "$APP_USER" -H bash -c 'cd ~ && (pm2 describe pm2-logrotate >/dev/null 2>&1 || pm2 install pm2-logrotate >/dev/null)'

echo "== Caddy: https://$HOST -> 127.0.0.1:$PORT"
getent hosts "$HOST" >/dev/null || echo "WARNING: $HOST doesn't resolve yet; Caddy will keep retrying its certificate once the DNS record exists." >&2
mkdir -p /etc/caddy/sites
cat > /etc/caddy/sites/admin.caddy <<EOF
$HOST {
	encode zstd gzip
	reverse_proxy 127.0.0.1:$PORT
}
EOF
if ! grep -q '^import /etc/caddy/sites/' /etc/caddy/Caddyfile; then
  cp /etc/caddy/Caddyfile "/etc/caddy/Caddyfile.bak-$(date -u +%Y%m%d%H%M%S)"
  printf '\nimport /etc/caddy/sites/*.caddy\n' >> /etc/caddy/Caddyfile
fi
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl reload caddy

echo "== checks"
if sudo -u "$APP_USER" test -r "/srv/atelier/shared/backend.env"; then echo "FAIL: $APP_USER can read the API's secrets" >&2; exit 1; fi
if id -nG "$APP_USER" | grep -qw sudo; then echo "FAIL: $APP_USER is in the sudo group" >&2; exit 1; fi
echo "ok: $APP_USER can't read the API's secrets and has no sudo"
sleep 2
curl -fsS http://127.0.0.1:8787/api/health >/dev/null && echo "ok: store API still healthy"

echo "== done. Your colleague can now log in as $APP_USER@<this server> and deploy."
