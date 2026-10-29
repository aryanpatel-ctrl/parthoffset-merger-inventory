const express = require('express');
const whatsapp = require('../../../core/utils/whatsapp');
const messaging = require('../services/whatsappMessaging.service');
const logger = require('../../../utils/logger');

/**
 * Meta's WhatsApp webhook (public): delivery reports (sent, delivered, read, failed) and supplier replies.
 * Set in Meta: Callback URL = <PUBLIC_APP_URL>/webhooks/whatsapp, Verify token = WHATSAPP_VERIFY_TOKEN,
 * and subscribe to the "messages" field.
 *
 * Every POST must carry Meta's signature (X-Hub-Signature-256, made with the app secret) over the exact
 * bytes received, so the body is read raw here.
 */
const router = express.Router();

// Meta checks the address once when it is saved
router.get('/', (req, res) => {
  const expected = whatsapp.settings().verifyToken;
  if (req.query['hub.mode'] === 'subscribe' && expected && req.query['hub.verify_token'] === expected) {
    return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || ''));
  }
  logger.warn('WhatsApp webhook verification refused', { mode: req.query['hub.mode'] });
  return res.sendStatus(403);
});

router.post('/', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!whatsapp.isValidSignature(raw, req.get('x-hub-signature-256'))) {
    logger.warn('WhatsApp webhook with a wrong or missing signature refused');
    return res.sendStatus(401);
  }
  let payload;
  try {
    payload = JSON.parse(raw.toString('utf8'));
  } catch {
    return res.sendStatus(400);
  }
  // Answer at once (Meta retries slow answers); the work continues in the background
  res.sendStatus(200);
  messaging.handleWebhook(payload).catch((error) => logger.error('WhatsApp webhook processing failed', { error: error.message }));
  return undefined;
});

module.exports = router;
