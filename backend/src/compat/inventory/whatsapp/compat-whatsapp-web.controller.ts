import { Get, Post } from '@nestjs/common';
import * as QRCode from 'qrcode';
import { RequirePermission } from '../../../modules/auth/auth.guard';
import { WhatsAppWebService } from '../../../integration/whatsapp/web/whatsapp-web.service';
import { CompatController, oldOk } from '../../compat-http';

/** Who may read the groups: who changes the settings, and who makes or changes a supplier / vendor (their form's list) */
const GROUP_READERS = ['settings_manage', 'supplier_create', 'supplier_update'];

/**
 * WhatsApp Web (linked by QR code): from the top bar of the screens its status (the code to scan while connecting, the
 * linked account when connected), connect and disconnect (logs out); and the groups of the linked account, which the
 * Supplier and Vendor forms offer as their "WhatsApp Group". Changing what the server sends WhatsApp through is a change
 * of settings: the right is settings_manage (the Super Admin holds it); reading the groups is also a supplier editor's.
 */
@CompatController('whatsapp-web')
export class CompatWhatsAppWebController {
  constructor(private readonly web: WhatsAppWebService) {}

  /** The status; the code as an image to show (a data address), the text of it as well */
  @Get('status')
  @RequirePermission('settings_manage')
  async status() {
    const { qr, ...rest } = this.web.status();
    const qrImage = qr ? await QRCode.toDataURL(qr, { margin: 1, width: 280 }) : null;
    return oldOk('WhatsApp status', { ...rest, qr, qrImage });
  }

  /** Starts the connection (the status then shows the code to scan) */
  @Post('connect')
  @RequirePermission('settings_manage')
  async connect() {
    await this.web.connect();
    return oldOk('Connecting to WhatsApp', this.web.status());
  }

  /** Logs out of WhatsApp: the linked device goes and the next connection asks for a scan */
  @Post('disconnect')
  @RequirePermission('settings_manage')
  async disconnect() {
    await this.web.disconnect();
    return oldOk('WhatsApp disconnected', this.web.status());
  }

  /**
   * The groups for the "WhatsApp Group" dropdown of the Supplier and Vendor forms: also for who may make or change a
   * supplier (they see the names of the linked number's groups). Connecting and disconnecting stay with settings_manage
   */
  @Get('groups')
  @RequirePermission(GROUP_READERS)
  async groups() {
    return oldOk('WhatsApp groups', await this.web.groups());
  }
}
