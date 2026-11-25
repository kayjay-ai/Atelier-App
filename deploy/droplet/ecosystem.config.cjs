// pm2 process for the Atelier API on the Droplet (see deploy/droplet/README.md).
// /srv/atelier/current points at the live release; backend/.env in each release
// links to /srv/atelier/shared/backend.env (index.mjs loads it with dotenv).
module.exports = {
  apps: [
    {
      name: 'atelier-api',
      cwd: '/srv/atelier/current/backend',
      script: 'index.mjs',
      // HOST: listen on loopback only; Caddy (same machine) is the one way in.
      env: { NODE_ENV: 'production', HOST: '127.0.0.1' },
      max_memory_restart: '600M',
      time: true,
    },
  ],
}
