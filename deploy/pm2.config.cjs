// pm2 runs the two Node processes on the VM host and keeps them alive across
// crashes and reboots. The worker runs here (not in a container) so it can call
// the host Docker daemon and resolve the seccomp profile's host path.
//
//   Setup once:  pm2 start deploy/pm2.config.cjs && pm2 save && pm2 startup
//   Then:        pm2 status | pm2 logs | pm2 restart all
//
// Both processes read server/.env via the config module, so no secrets live here.
module.exports = {
  apps: [
    {
      name: "oj-api",
      cwd: "./server",
      script: "src/index.js",
      env: { NODE_ENV: "production" },
    },
    {
      name: "oj-worker",
      cwd: "./server",
      script: "src/worker/start.js",
      env: { NODE_ENV: "production" },
    },
  ],
};
