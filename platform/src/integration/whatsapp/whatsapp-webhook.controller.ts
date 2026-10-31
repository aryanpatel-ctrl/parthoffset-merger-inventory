import { Controller, Get, Headers, Inject, Logger, Post, Query, Req, Res } from '@nestjs/common';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request, Response } from 'express';
import { ENV, Env } from '../../config/env';
import { Public } from '../../modules/auth/auth.guard';
import { isValidSignature, verifyChallenge } from './whatsapp-webhook';
import { WhatsAppWebhookService } from './whatsapp-webhook.service';

/**
 * Meta's WhatsApp webhook (the current app's whatsappWebhook.routes.js): no sign-in, Meta's own checks are the key.
 * Set in Meta: Callback URL <the server>/webhooks/whatsapp, Verify token WHATSAPP_VERIFY_TOKEN, the "messages" field.
 * Every POST must carry Meta's signature (X-Hub-Signature-256, made with WHATSAPP_APP_SECRET) over the exact bytes
 * received; the answer is plain, as Meta expects (not the app's envelope).
 */
@Controller('webhooks/whatsapp')
export class WhatsAppWebhookController {
  private readonly logger = new Logger('WhatsAppWebhook');

  constructor(
    private readonly hooks: WhatsAppWebhookService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Meta checks the address once, when it is saved: its challenge back, only with this server's verify token */
  @Public()
  @Get()
  verify(@Query() query: Record<string, unknown>, @Res() res: Response) {
    const challenge = verifyChallenge(query, this.env.WHATSAPP_VERIFY_TOKEN);
    if (challenge === null) {
      this.logger.warn(`WhatsApp webhook check refused (mode ${String(query['hub.mode'] ?? '-')})`);
      res.sendStatus(403);
      return;
    }
    res.status(200).type('text/plain').send(challenge);
  }

  /** Delivery reports and suppliers' messages: refused without a valid signature; each item applied on its own */
  @Public()
  @Post()
  async receive(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') signature: string | undefined, @Res() res: Response) {
    const raw = req.rawBody;
    if (!isValidSignature(raw, signature, this.env.WHATSAPP_APP_SECRET)) {
      this.logger.warn('WhatsApp webhook with a wrong or missing signature refused');
      res.sendStatus(401);
      return;
    }
    let payload: unknown;
    try {
      payload = JSON.parse((raw as Buffer).toString('utf8'));
    } catch {
      res.sendStatus(400);
      return;
    }
    await this.hooks.handle(payload);
    res.sendStatus(200);
  }
}
