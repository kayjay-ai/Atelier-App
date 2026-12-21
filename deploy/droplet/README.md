# API on the DigitalOcean Droplet

The API (`backend/`) runs on one Ubuntu 24.04 Droplet (its data is on AWS: RDS, Cognito, S3; the
same scripts would also set up an EC2 server, see "On EC2" below): Caddy terminates HTTPS and
proxies to Node 22 on `127.0.0.1:8787`, kept alive by pm2 as the `atelier` user.

| File | Runs where | Does |
|---|---|---|
| `setup.sh` | server, once (re-runnable) | Node 22, pm2, Caddy, firewall, swap, app user, daily cron |
| `deploy.sh` | your machine | `git archive` of the committed backend → server, then `activate.sh` |
| `activate.sh` | server | `npm ci` (backend only), switch `current`, restart, health check |
| `Caddyfile` | server | HTTPS for the API host |
| `log-retention.sh` | server, once (re-runnable; `setup.sh` runs it) | Keeps every log at most 180 days: logrotate for the job logs, pm2-logrotate, journald |
| `add-admin.sh` | server, once (re-runnable) | Gives the admin portal its own user, folder and HTTPS host |
| `ecosystem.config.cjs` | server | the pm2 process |

## Server layout

```
/srv/atelier/releases/<utc-time>-<sha>/   one folder per deploy (last 5 kept)
/srv/atelier/current -> releases/...      the live release
/srv/atelier/shared/backend.env           production secrets (linked as backend/.env)
/srv/atelier/shared/daily.log             output of the daily job
/srv/atelier/shared/reconcile.log         output of the payment safety net (every 30 min)
                                          (both rotated daily, kept 180 days: log-retention.sh)
```

## First time

```bash
# 1. copy the scripts up and prepare the server
scp -r deploy/droplet root@64.227.155.17:/root/
ssh root@64.227.155.17 'bash /root/droplet/setup.sh "api.atelierbyquasar.in, 64-227-155-17.sslip.io"'

# 2. production secrets: start from backend/.env.example, then set at least
#    DATABASE_URL, DATABASE_CA_FILE=/srv/atelier/shared/rds-ca.pem (setup.sh downloads it),
#    AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, COGNITO_USER_POOL_ID,
#    COGNITO_CLIENT_ID, S3_BUCKET_USER_PHOTOS, S3_BUCKET_TRYON_RESULTS, S3_BUCKET_CUSTOMER_PHOTOS,
#    OWNER_TOKEN_SECRET, FILE_LINK_SECRET, GEMINI keys,
#    CORS_ALLOWED_ORIGINS=<web app origin>, APP_PUBLIC_URL=<web app origin>,
#    API_PUBLIC_URL=https://api.atelierbyquasar.in
scp backend/.env.production root@64.227.155.17:/srv/atelier/shared/backend.env
ssh root@64.227.155.17 'chown atelier: /srv/atelier/shared/backend.env && chmod 600 /srv/atelier/shared/backend.env'

# 3. deploy
bash deploy/droplet/deploy.sh
```

Then register `https://<api-host>/api/payments/webhook` in the Cashfree dashboard.

## On EC2 (if the API moves there later)

- Ubuntu 24.04, with an IAM instance role that may use the S3 bucket and the Cognito user
  pool (the AWS SDK picks the role up by itself: no access keys in `backend.env`).
- The security group opens 80 and 443 to everyone, and nothing else; RDS accepts 5432 only
  from this server's security group.
- Log in with the `ubuntu` user (it has sudo), through Session Manager rather than an open
  port 22: install the AWS CLI and its Session Manager plugin, then add to `~/.ssh/config`

  ```
  Host atelier-api
    HostName <instance-id>
    User ubuntu
    ProxyCommand aws ssm start-session --profile atelier --region ap-south-1 --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p
  ```

  and deploy with `ATELIER_HOST=atelier-api bash deploy/droplet/deploy.sh`. The scripts
  use sudo, so they work for `ubuntu@` here and `root@` on the Droplet.
- Run `setup.sh` once with `sudo bash setup.sh "api.atelierbyquasar.in"`.

## The admin portal on the same server

The admin portal (a separate repo) runs here too, as its own Linux user `atelier-admin`
from `/srv/atelier-admin`, on `127.0.0.1:3000`, served at `https://admin-api.atelierbyquasar.in`.
Its Caddy site is `/etc/caddy/sites/admin.caddy`, which the `import` line in `Caddyfile`
pulls in, so re-running `setup.sh` keeps it. That user can't read `/srv/atelier/shared/backend.env`.

Set it up (or add another key) with `add-admin.sh`, given the colleague's public key file:

```bash
scp deploy/droplet/add-admin.sh colleague.pub root@64.227.155.17:/root/
ssh root@64.227.155.17 'bash /root/add-admin.sh /root/colleague.pub'
```

## Everyday

| Task | Command |
|---|---|
| Deploy the current commit | `bash deploy/droplet/deploy.sh` |
| Change a secret | edit `/srv/atelier/shared/backend.env`, then `sudo -u atelier -H pm2 restart atelier-api --update-env` |
| Logs | `sudo -u atelier -H pm2 logs atelier-api` |
| Roll back | `ls /srv/atelier/releases`, then `bash /srv/atelier/current/deploy/droplet/activate.sh <release>` |
| Run the daily job now | `cd /srv/atelier/current && sudo -u atelier -H npm run job:daily` |

The API's address is `https://api.atelierbyquasar.in`: a Cloudflare DNS record (A,
DNS only, so Caddy gets its own certificate) pointing at the Droplet. Caddy also still
answers on the old `64-227-155-17.sslip.io` (it resolves to the Droplet's IP), because
older builds and web pages may still call it. Drop that alias only when nothing uses
it. To change the host: point the A record, re-run `setup.sh "<hosts>"`, and update
`API_PUBLIC_URL`, the Cashfree webhook and the app's `EXPO_PUBLIC_API_URL`.
