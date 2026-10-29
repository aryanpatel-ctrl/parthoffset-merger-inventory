/**
 * ParthOffset API Server
 *
 * Entry point for application (MVC + Service Layer + Audit Logging - Fixed Reason).
 */

require('dotenv').config();

const app = require('./app');
const connectDB = require('./db/connect');
const { appConfig } = require('./config');
const logger = require('./utils/logger');

const PORT = appConfig.port || 8001;

// Connect to database and start server
connectDB()
  .then(() => {
    app.listen(PORT, () => {
      logger.info(`🚀 ParthOffset API running on http://localhost:${PORT}`);
      logger.info(`📦 Environment: ${appConfig.env}`);

      // Email Poller: vendor replies to process-approval mails (checks every 60 seconds). On by default;
      // DISABLE_EMAIL_POLLER=true turns it off (e.g. a test server that must not read the shared inbox)
      if (process.env.DISABLE_EMAIL_POLLER === 'true') {
        logger.info('EmailPoller is disabled via environment variable.');
      } else {
        const emailPoller = require('./core/utils/EmailPoller');
        setInterval(() => {
          emailPoller.checkInbox().catch(err => logger.error("EmailPoller interval error:", err));
        }, 60 * 1000); // 60 seconds for lightweight, reliable vendor replies

        // Run once on startup
        emailPoller.checkInbox().catch(err => logger.error("EmailPoller startup error:", err));
      }

      // Automatic reminders to suppliers before RFQ deadlines
      require('./modules/inventory/services/rfqCommunication.service').startReminderScheduler();
      // Daily stock integrity check: every stock row must equal its ledger total (#67)
      require('./modules/inventory/services/inventoryStock.service').startIntegrityScheduler();
      // Reminders to suppliers while a PO they have stays on hold
      require('./modules/inventory/services/poHoldReminders').start();
      // Side effects recorded with their business writes (Job Card status, supplier e-mails) are carried out here
      require('./modules/inventory/services/outboxHandlers');
      require('./core/utils/outbox').startWorker({ intervalMs: 5000 });
    });
  })
  .catch((error) => {
    logger.error('❌ Failed to connect to database:', error);
    process.exit(1);
  });

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception:', error);
  process.exit(1);
});

// Force nodemon restart - trigger 3
