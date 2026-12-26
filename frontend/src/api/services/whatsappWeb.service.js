/**
 * WhatsApp Web (linked by QR code, run by the backend): the top bar's WhatsApp popup and the forms' WhatsApp Group list.
 *   status      { state: off | idle | starting | qr | ready | failed, enabled, qrImage, account: { number, name }, error }
 *   connect     starts the connection (the status then carries the code to scan)
 *   disconnect  logs out of WhatsApp (the next connection asks for a scan)
 *   groups      [{ id, name }] of the linked account
 * status / connect / disconnect: "change settings" (inventorySettings_update on the screens); groups: also supplier editors.
 */
import apiClient from '../client';

export const whatsappWebService = {
  status: async (options = {}) => apiClient.get('/whatsapp-web/status', options),
  connect: async () => apiClient.post('/whatsapp-web/connect'),
  disconnect: async () => apiClient.post('/whatsapp-web/disconnect'),
  groups: async () => apiClient.get('/whatsapp-web/groups'),
};

export default whatsappWebService;
