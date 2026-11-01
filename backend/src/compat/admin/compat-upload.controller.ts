import { HttpCode, Post, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { Principal } from '../../core/authz/authz';
import { DomainError } from '../../core/domain-error';
import type { Ctx } from '../../db/db.service';
import { DbService } from '../../db/db.service';
import { FilesService, Upload } from '../../integration/files/files.service';
import { Auth, SignedIn } from '../../modules/auth/auth.guard';
import { CompatController, CompatError } from '../compat-http';

/** The largest upload read at all (the files store checks FILE_MAX_MB) */
const READ_LIMIT = { limits: { fileSize: 100 * 1024 * 1024 + 1, files: 10 } };
/** The path the screens keep for an uploaded file: its platform id (the record takes it by it when saved) */
export const uploadPathOf = (fileId: string) => `files/${fileId}`;
const UUID = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/** The uploaded files' ids in what a form sends back ({ name, path } or a path, one or a list) */
export const uploadIdsOf = (...values: unknown[]): string[] => {
  const out = new Set<string>();
  const visit = (v: unknown) => {
    if (!v) return;
    if (Array.isArray(v)) { v.forEach(visit); return; }
    const path = typeof v === 'string' ? v : typeof v === 'object' ? (v as { path?: unknown }).path : null;
    const m = typeof path === 'string' && path.startsWith('files/') ? UUID.exec(path) : null;
    if (m) out.add(m[1].toLowerCase());
  };
  values.forEach(visit);
  return [...out];
};

/**
 * Files a form saved with its record, attached to it now (the current screens upload first and save the path with the
 * record): each a staged upload of this user's; one that is gone or someone else's refused in words
 */
export const attachUploads = async (files: FilesService, ctx: Ctx, who: Principal, docId: string, ...values: unknown[]) => {
  for (const id of uploadIdsOf(...values)) {
    await files.attachStaged(ctx, who, docId, id).catch((e) => {
      if (e instanceof DomainError) throw new CompatError(e.httpStatus === 403 ? 403 : 400, e.message);
      throw e;
    });
  }
};

/**
 * The current app's POST /admin/upload?folderName= (Admin/utils/fileUpload.js: multipart "files", one or more): each
 * file staged on the platform's files store for its uploader for 24 hours (lead decision 2026-10-31), answered as the
 * current app ({ status, message, files: [path] }, the path "files/<id>"); a record saved with that path takes the file
 * (attachUploads), else it is removed after its time. Anyone signed in may upload, as in the current app
 */
@CompatController()
export class CompatUploadController {
  constructor(private readonly db: DbService, private readonly files: FilesService) {}

  @Post('upload')
  @HttpCode(200)
  @SignedIn()
  @UseInterceptors(FilesInterceptor('files', 10, READ_LIMIT))
  async upload(@Auth() who: Principal, @UploadedFiles() files: Upload[] | undefined) {
    if (!files?.length) return { message: 'No files uploaded', status: false, errors: ['No files uploaded'] };
    const paths: string[] = [];
    try {
      await this.db.inContext({ tenantId: who.tenantId, userId: who.userId }, async (ctx) => {
        for (const f of files) paths.push(uploadPathOf((await this.files.stage(ctx, f)).id));
      });
    } catch (e) {
      if (e instanceof DomainError) throw new CompatError(400, e.message);
      throw e;
    }
    return { message: 'Files uploaded successfully', status: true, files: paths };
  }
}
