#!/usr/bin/env bash
# Keep the Droplet's logs to a rolling window of at most 180 days, as the
# Privacy Policy says ("System logs are kept for a rolling window of up to 180
# days"). Safe to re-run. setup.sh runs it; on a server set up before it
# existed, run it once as root:
#   scp deploy/droplet/log-retention.sh root@<droplet>:/root/
#   ssh root@<droplet> 'bash /root/log-retention.sh'
#
# Covers:
#   /srv/atelier/shared/*.log   the daily job and the payment reconcile (cron)
#   pm2 logs                    the API (user atelier) and the admin portal
#                               (user atelier-admin, when add-admin.sh was run)
#   the systemd journal         Caddy, cron, ssh and the system
# Caddy keeps no access log (the Caddyfile has no `log` directive).
set -euo pipefail

DAYS=180
APP_USER=atelier
APP_DIR=/srv/atelier

echo "== logrotate: $APP_DIR/shared/*.log, daily, kept $DAYS days"
# Cron appends with >>, reopening the file on every run, so a plain
# rename + new file is safe. `su`: the folder belongs to the app user.
cat > /etc/logrotate.d/atelier <<EOF
$APP_DIR/shared/*.log {
  su $APP_USER $APP_USER
  daily
  rotate $DAYS
  maxage $DAYS
  missingok
  notifempty
  compress
  delaycompress
  create 0640 $APP_USER $APP_USER
}
EOF
chmod 644 /etc/logrotate.d/atelier
logrotate --debug /etc/logrotate.d/atelier >/dev/null 2>&1 || { echo "logrotate rejected /etc/logrotate.d/atelier" >&2; logrotate --debug /etc/logrotate.d/atelier; exit 1; }

echo "== pm2-logrotate: rotate daily, keep $DAYS files, compressed"
for user in "$APP_USER" atelier-admin; do
  id -u "$user" >/dev/null 2>&1 || continue
  run() { sudo -u "$user" -H bash -c "cd ~ && $1"; }
  run "pm2 describe pm2-logrotate" >/dev/null 2>&1 || run "pm2 install pm2-logrotate" >/dev/null
  run "pm2 set pm2-logrotate:rotateInterval '0 0 * * *'" >/dev/null
  run "pm2 set pm2-logrotate:retain $DAYS" >/dev/null
  run "pm2 set pm2-logrotate:compress true" >/dev/null
  echo "   $user: done"
done

echo "== journald: entries older than $DAYS days are dropped"
mkdir -p /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/atelier-retention.conf <<EOF
[Journal]
MaxRetentionSec=${DAYS}day
EOF
systemctl restart systemd-journald
journalctl --vacuum-time="${DAYS}d" >/dev/null 2>&1 || true

echo "== done: logs on this server are kept at most $DAYS days."
