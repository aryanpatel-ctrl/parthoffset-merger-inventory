import { Body, Controller, Get, Header, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ok } from '../../../common/http';
import { DomainError } from '../../../core/domain-error';
import { FilesService } from '../../../integration/files/files.service';
import { Public } from '../../../modules/auth/auth.guard';
import { KeepPhoto, OperatorLinkService } from '../../../modules/manufacturing/operator-link.service';

type Input = Record<string, unknown> | undefined;

/** The operator's phone page (owner 2026-12-26; no sign-in: their personal link is the key): only the jobs they have now */
@Controller('api/public/operator')
export class PublicOperatorController {
  constructor(private readonly phone: OperatorLinkService, private readonly files: FilesService) {}

  /** The photo taken on the phone (a data URL, made small there), kept on the work order */
  private photo(value: unknown): KeepPhoto {
    return async (ctx, woId) => {
      const m = typeof value === 'string' ? /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(value) : null;
      if (!m) return null;
      const content = Buffer.from(m[1], 'base64');
      if (content.length < 4 || content[0] !== 0xff || content[1] !== 0xd8) throw new DomainError('That photo could not be read: take it again', 422, 'photo');
      return (await this.files.keepFromLink(ctx, woId, [{ fileName: 'operator-photo.jpg', ext: '.jpg', content }]))[0]?.id ?? null;
    };
  }

  @Public()
  @Get(':company/:token')
  @Header('Cache-Control', 'no-store')
  async view(@Param('company') company: string, @Param('token') token: string) {
    return ok('Operator', await this.phone.view(company, token));
  }

  /** The job's picture (its Job Sheet's front image) */
  @Public()
  @Get(':company/:token/picture/:key')
  async picture(@Param('company') company: string, @Param('token') token: string, @Param('key') key: string, @Res() res: Response) {
    const image = await this.phone.sheetOf(company, token, key, (ctx, field) => this.files.imageOf(ctx, field));
    if (!image) throw new DomainError('No picture', 404);
    res.setHeader('Content-Type', image.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    // Shown on the screens' own address, which may not be the API's
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.end(image.content);
  }

  /** One press on a job { job, … }: start, use / unuse / tools-ok / make-ready-stop / production-start / production-stop / output (its Make Ready, Production and count), first-sheet, pause, count, resume, finish, machine, tool, material */
  @Public()
  @Post(':company/:token/:action')
  @HttpCode(200)
  async act(@Param('company') company: string, @Param('token') token: string, @Param('action') action: string, @Body() body: Input) {
    const b = body && typeof body === 'object' ? body : {};
    const p = this.phone;
    const photo = this.photo(b.photo);
    const on: Record<string, () => Promise<unknown>> = {
      start: () => p.start(company, token, b.job),
      use: () => p.use(company, token, b.job, b),
      unuse: () => p.unuse(company, token, b.job, b.id),
      'tools-ok': () => p.toolsOk(company, token, b.job),
      'make-ready-stop': () => p.stopMakeReady(company, token, b.job, b),
      'hold-stopped': () => p.holdStopped(company, token, b.job),
      'production-start': () => p.startProduction(company, token, b.job),
      'production-stop': () => p.stopProduction(company, token, b.job),
      output: () => p.output(company, token, b.job, b),
      'first-sheet': () => p.firstSheet(company, token, b.job, b, photo),
      pause: () => p.pause(company, token, b.job, b),
      count: () => p.countDue(company, token, b.job, b),
      resume: () => p.resume(company, token, b.job),
      finish: () => p.finish(company, token, b.job, b),
      machine: () => p.machine(company, token, b.job, photo),
      tool: () => p.tool(company, token, b.job, b, photo),
      material: () => p.extra(company, token, b.job, b),
    };
    if (!Object.hasOwn(on, action)) throw new DomainError('Not found', 404);
    return ok('Saved', await on[action]());
  }
}
