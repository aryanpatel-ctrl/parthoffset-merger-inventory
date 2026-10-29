const { PDFDocument, StandardFonts } = require('pdf-lib');
const whatsapp = require('../../../core/utils/whatsapp');
const waTemplates = require('./whatsappTemplates');
const messaging = require('./whatsappMessaging.service');

/**
 * Setting up WhatsApp: connection check, test message, and submitting the message templates to Meta.
 */

/** Everything an admin needs to see in one place */
const overview = async () => {
  const s = whatsapp.settings();
  const connection = await whatsapp.verifyConnection();
  const templates = await whatsapp.listTemplates();
  const wanted = Object.values(waTemplates.NAMES);
  const byName = new Map((templates.templates || []).map((t) => [t.name, t]));
  return {
    settings: {
      phoneNumberId: !!s.phoneNumberId,
      businessAccountId: !!s.businessAccountId,
      accessToken: !!s.token,
      appSecret: !!s.appSecret,
      verifyToken: !!s.verifyToken,
      appId: !!s.appId,
      publicUrl: waTemplates.publicBase() || null,
      webhookUrl: waTemplates.publicBase() ? `${waTemplates.publicBase()}/webhooks/whatsapp` : null,
      language: s.language,
    },
    connection,
    templates: templates.success
      ? wanted.map((name) => ({ name, status: byName.get(name)?.status || 'NOT_SUBMITTED', reason: byName.get(name)?.rejected_reason || null }))
      : { error: templates.error },
    usage: await messaging.usage(),
  };
};

/** Send Meta's ready-made "hello_world" template (exists in every account) to check the set-up */
const sendTest = async (to) => whatsapp.sendTemplate({ to, template: 'hello_world', language: 'en_US' });

/** A one-page sample PDF for the template examples */
const samplePdf = async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([420, 300]);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  page.drawText('Sample purchase order', { x: 40, y: 240, size: 18, font });
  page.drawText('PO-2026-0005', { x: 40, y: 210, size: 12, font });
  return Buffer.from(await doc.save());
};

/**
 * Submit every template that is not in the account yet. Templates with the PO PDF need a sample file
 * (WHATSAPP_APP_ID); without it those are skipped with a clear reason.
 */
const submitTemplates = async () => {
  if (!waTemplates.publicBase()) return { success: false, error: 'PUBLIC_APP_URL is needed: the template buttons open supplier links on it.' };
  const existing = await whatsapp.listTemplates();
  if (!existing.success) return { success: false, error: existing.error };
  const have = new Set(existing.templates.map((t) => t.name));

  let documentHandle = null;
  let handleError = null;
  const needsDocument = (d) => d.components.some((c) => c.type === 'HEADER' && c.format === 'DOCUMENT');
  const all = waTemplates.definitions({ documentHandle: 'pending' });
  if (all.some((d) => !have.has(d.name) && needsDocument(d))) {
    const up = await whatsapp.uploadSampleHandle(await samplePdf(), { fileName: 'sample-po.pdf' });
    if (up.success) documentHandle = up.handle;
    else handleError = up.error;
  }

  const results = [];
  for (const def of waTemplates.definitions({ documentHandle })) {
    if (have.has(def.name)) {
      results.push({ name: def.name, result: 'already in the account' });
      continue;
    }
    if (needsDocument(def) && !documentHandle) {
      results.push({ name: def.name, result: `skipped: the sample PDF could not be uploaded (${handleError})` });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const res = await whatsapp.createTemplate(def);
    results.push({ name: def.name, result: res.success ? `submitted (${res.status || 'PENDING'})` : `refused: ${res.error}` });
  }
  return { success: true, results, linkBase: waTemplates.publicBase() };
};

module.exports = { overview, sendTest, submitTemplates, samplePdf };
