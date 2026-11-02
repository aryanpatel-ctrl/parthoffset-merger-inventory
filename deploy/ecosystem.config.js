/**
 * parthoffset_merged: the new ParthOffset ERP on the production server, run by its OWN pm2
 * (PM2_HOME=/root/parthoffset_merged/.pm2), so the server's other pm2 apps are never touched.
 * "current" points at the live release (releases/<version>); shared/ keeps the encrypted settings (.env.enc),
 * uploads and logs across releases. Started and restarted only through deploy/activate.sh and deploy/restart.sh,
 * which hand the settings key (ENV_KEY) to the backend; it is never stored on the server.
 */
const R = '/root/parthoffset_merged';
const logs = (name) => ({ out_file: `${R}/shared/logs/${name}.out.log`, error_file: `${R}/shared/logs/${name}.err.log`, time: true });

module.exports = {
  apps: [
    {
      // API + supplier pages (quote / PO / return links) + WhatsApp webhook on 4120
      name: 'merged-parth-backend',
      cwd: `${R}/current/backend`,
      script: 'scripts/start-encrypted.js',
      // Pinned here, not only in the settings file (a value set here wins over .env.enc, see start-encrypted.js):
      //   PORT 4120          the port the health checks of activate.sh / restart.sh call
      //   REQUIRED_DB_NAME   the app refuses to start on any other database (db/connect.js), so a missing or wrong
      //                      MONGO_DB_NAME in the settings can never start this server on another database (e.g. the
      //                      real one on the same cluster). MONGO_DB_NAME itself still comes from .env.enc.
      //                      activate.sh / restart.sh check the same name on /health: keep the three in step.
      //   DISABLE_EMAIL_POLLER  the team's inbox reader (vendor replies to process-approval mails) stays off on this
      //                      test system: it would read and act on the same mailbox as the factory's live app
      //   WHATSAPP_ENABLED   false: no WhatsApp message leaves this test system (owner decision 2026-10-29); the
      //                      screens grey the WhatsApp buttons out ("temporarily unavailable"). 'true' turns it on.
      //   MAIL_ALLOWED_RECIPIENTS  every email from this test system goes only to the owner's two test addresses
      //                      (and their "+tag" forms); any other recipient is dropped (core/utils/mailGuard.js,
      //                      owner's rule 2026-10-30). deploy/deploy-from-mac.sh "run" sets the same for scripts.
      //   PUBLIC_API_BASE_URL, BACKEND_URL  this server's own address in every link it makes (vendor tracking links of
      //                      plates / die / foils / emboss / coating, ArtWork approval and feedback-image links, file
      //                      links, the feedback-image redirect). Without them the team's code falls back to the
      //                      factory's live API (erpapi, because NODE_ENV is production) or the UAT one (erpuatapi), so
      //                      this test system would send people to another system and its database (owner 2026-10-30:
      //                      "not use erpuat database, use our mergeerp").
      env: {
        NODE_ENV: 'production',
        PORT: 4120,
        REQUIRED_DB_NAME: 'parthoffset_merged_test',
        DISABLE_EMAIL_POLLER: 'true',
        WHATSAPP_ENABLED: 'false',
        MAIL_ALLOWED_RECIPIENTS: 'patelaryan2707@gmail.com,hetnpatel2004@gmail.com',
        PUBLIC_API_BASE_URL: 'https://mergeerpapi.parthoffset.shridaay.com',
        BACKEND_URL: 'https://mergeerpapi.parthoffset.shridaay.com/api/public',
      },
      max_memory_restart: '700M',
      ...logs('backend'),
    },
    {
      // The built website (single-page app) on 3120; it never needs the settings key
      name: 'merged-parth-web',
      script: 'serve',
      env: { PM2_SERVE_PATH: `${R}/current/web`, PM2_SERVE_PORT: 3120, PM2_SERVE_SPA: 'true', PM2_SERVE_HOMEPAGE: '/index.html' },
      filter_env: ['ENV_KEY'],
      ...logs('web'),
    },
  ],
};
