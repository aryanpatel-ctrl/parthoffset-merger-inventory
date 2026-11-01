import { Controller, Delete, Get, Param, ParseUUIDPipe, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { ok } from '../../common/http';
import { Principal } from '../../core/authz/authz';
import { Ctx, DbService } from '../../db/db.service';
import { Auth, RequirePermission, RightInService, SignedIn } from '../../modules/auth/auth.guard';
import { COMPANY_FILES_RIGHT, FilesService, Upload } from './files.service';

/** The largest upload read at all (FILE_MAX_MB, checked by the service, is at most this) */
const READ_LIMIT = { limits: { fileSize: 100 * 1024 * 1024 + 1, files: 1 } };

/** What the routes check (@RightInService): the document's own rights */
const READ = "the document type's read right for its company and plant (DocumentType.readRights)";
const WRITE = "the document type's file right for its company and plant (DOC_RIGHTS: write, or own on your own document)";

/**
 * Files of documents (MR, RFQ, PO) and of a company (its logo). Each route checks the document's own rights for its
 * company and plant (its type's read rights, DocumentType.readRights, to list and download; DOC_RIGHTS: its write
 * right, or the own-document right, to add and remove) or the company's settings_manage, so no single right is named
 * on the routes: they say so with @RightInService.
 */
@Controller('admin')
export class FilesController {
  constructor(private readonly db: DbService, private readonly files: FilesService) {}

  private run<T>(who: Principal, work: (ctx: Ctx) => Promise<T>) {
    return this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, work);
  }

  @Get('documents/:id/files')
  @RightInService(READ)
  async list(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return ok('Files', await this.run(who, (ctx) => this.files.list(ctx, who, id)));
  }

  /** multipart/form-data with one "file" */
  @Post('documents/:id/files')
  @RightInService(WRITE)
  @UseInterceptors(FileInterceptor('file', READ_LIMIT))
  async attach(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Upload | undefined) {
    return ok('File attached', await this.run(who, (ctx) => this.files.attach(ctx, who, id, file)));
  }

  /**
   * A file uploaded before its record is saved (multipart "file"): kept for its uploader for 24 hours; the record takes
   * it by its id when saved (POST documents/:id/files/staged/:fileId), else it is removed (the scheduler)
   */
  @Post('files/staged')
  @SignedIn()
  @UseInterceptors(FileInterceptor('file', READ_LIMIT))
  async stage(@Auth() who: Principal, @UploadedFile() file: Upload | undefined) {
    return ok('File uploaded', await this.run(who, (ctx) => this.files.stage(ctx, file)));
  }

  /** A file this user uploaded before the document was saved, attached to it now */
  @Post('documents/:id/files/staged/:fileId')
  @RightInService(WRITE)
  async attachStaged(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @Param('fileId', ParseUUIDPipe) fileId: string) {
    return ok('File attached', await this.run(who, (ctx) => this.files.attachStaged(ctx, who, id, fileId)));
  }

  /** The company's logo (PNG / JPEG); its id goes in the letterhead setting (logoFileId) */
  @Post('org/companies/:id/files')
  @RequirePermission(COMPANY_FILES_RIGHT)
  @UseInterceptors(FileInterceptor('file', READ_LIMIT))
  async attachCompany(@Auth() who: Principal, @Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Upload | undefined) {
    return ok('File saved', await this.run(who, (ctx) => this.files.attachCompanyFile(ctx, who, id, file)));
  }

  @Get('files/:fileId')
  @RightInService(`${READ}; a company's own file (its logo): anyone signed in`)
  async download(@Auth() who: Principal, @Param('fileId', ParseUUIDPipe) fileId: string, @Res() res: Response) {
    const { file, content } = await this.run(who, (ctx) => this.files.content(ctx, who, fileId));
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(content);
  }

  @Delete('files/:fileId')
  @RightInService(`${WRITE}; a company's own file: settings_manage for the company`)
  async remove(@Auth() who: Principal, @Param('fileId', ParseUUIDPipe) fileId: string) {
    const { removed, storageKey } = await this.run(who, (ctx) => this.files.remove(ctx, who, fileId));
    await this.files.purge(storageKey);
    return ok('File removed', removed);
  }
}
