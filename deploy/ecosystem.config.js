// The two processes of the platform under PM2 (names start po-platform: nothing else on the server is touched)
const APP = '/root/new_parth_offset';
module.exports = {
  apps: [
    {
      name: 'po-platform-api', script: `${APP}/current/deploy/run-api.sh`, interpreter: 'bash', cwd: `${APP}/current/backend`,
      max_memory_restart: '700M', kill_timeout: 10000, out_file: `${APP}/shared/logs/api.out.log`, error_file: `${APP}/shared/logs/api.err.log`, time: true,
    },
    {
      // The built screens; every unknown path answers index.html (the screens' own routes)
      name: 'po-platform-web', script: 'serve', env: { PM2_SERVE_PATH: `${APP}/current/web`, PM2_SERVE_PORT: 3130, PM2_SERVE_SPA: 'true', PM2_SERVE_HOMEPAGE: '/index.html' },
      out_file: `${APP}/shared/logs/web.out.log`, error_file: `${APP}/shared/logs/web.err.log`,
    },
  ],
};
