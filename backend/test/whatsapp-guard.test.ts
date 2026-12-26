/**
 * A test server's WhatsApp allowed list (WHATSAPP_ALLOWED_RECIPIENTS, as MAIL_ALLOWED_RECIPIENTS for email): a message
 * goes only to a number on it, any other is refused before Meta and never retried; no list lets everyone through.
 */
import { describe, expect, test } from 'vitest';
import { loadEnv } from '../src/config/env';
import { SendError } from '../src/integration/mail/mail-transport';
import { GuardedWhatsApp, InMemoryWhatsApp, notAllowedReason, whatsAppTransportFor } from '../src/integration/whatsapp/whatsapp-transport';

const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://u:p@localhost:5432/x', JWT_SECRET: 'x'.repeat(40) } as Record<string, string>;
const message = (to: string) => ({ to, template: 'rfq_request', bodyParams: ['A'], language: 'en' }) as never;

describe('WhatsApp allowed list', () => {
  test('the list is read as numbers with the country code; a wrong one is refused at start', () => {
    const env = loadEnv({ ...base, WHATSAPP_ALLOWED_RECIPIENTS: '98250 12345, +91 98250-12345, 09825099999' });
    expect(env.WHATSAPP_ALLOWED_RECIPIENTS).toEqual(['919825012345', '919825099999']);
    expect(() => loadEnv({ ...base, WHATSAPP_ALLOWED_RECIPIENTS: '12345' })).toThrow(/not a phone number: 12345/);
  });

  test('on the list it goes out; off it, nothing reaches the transport and it is not retried', async () => {
    const inner = new InMemoryWhatsApp();
    const guard = new GuardedWhatsApp(inner, ['919825012345']);
    await guard.send(message('9825012345'));
    expect(inner.sent).toHaveLength(1);
    const refused = await guard.send(message('9898989898')).catch((e) => e);
    expect(refused).toBeInstanceOf(SendError);
    expect(refused.message).toBe(notAllowedReason('919898989898'));
    expect(refused.temporary).toBe(false);
    expect(inner.sent).toHaveLength(1);
  });

  test('a WhatsApp group goes out only when the group itself is on the list, never by its digits', async () => {
    const group = `120363000000000077${'@g'}.us`;
    expect(loadEnv({ ...base, WHATSAPP_ALLOWED_RECIPIENTS: `9825012345, ${group}` }).WHATSAPP_ALLOWED_RECIPIENTS).toEqual(['919825012345', group]);
    const inner = new InMemoryWhatsApp();
    const toGroup = { to: group, groupId: group, template: 'rfq_request', bodyParams: ['A'], language: 'en' } as never;
    expect((await new GuardedWhatsApp(inner, ['919825012345']).send(toGroup).catch((e) => e)).message).toBe(notAllowedReason(group));
    await new GuardedWhatsApp(inner, [group]).send(toGroup);
    expect(inner.sent).toHaveLength(1);
  });

  test('the server wraps its transport only when a list is given', () => {
    const on = { ...base, WHATSAPP_ENABLED: 'true', WHATSAPP_TRANSPORT: 'memory' };
    expect(whatsAppTransportFor(loadEnv(on))).toBeInstanceOf(InMemoryWhatsApp);
    expect(whatsAppTransportFor(loadEnv({ ...on, WHATSAPP_ALLOWED_RECIPIENTS: '9825012345' }))).toBeInstanceOf(GuardedWhatsApp);
  });
});
