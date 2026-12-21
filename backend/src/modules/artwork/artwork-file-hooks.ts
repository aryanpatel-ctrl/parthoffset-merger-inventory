import { Injectable } from '@nestjs/common';
import { Ctx } from '../../db/db.service';

/** A page to keep as a file of an ArtWork */
export interface KeptPage { fileName: string; ext: string; content: Buffer }

/**
 * Where an ArtWork keeps the client's marked pages as its files without knowing the files store (ARCHITECTURE.md: a
 * lower module asks through a hook). The integration layer provides it (IntegrationModule, FilesService.keepFromLink);
 * none provided: no pages are kept (the marks themselves still are)
 */
@Injectable()
export class ArtworkFileHooks {
  private source: ((ctx: Ctx, artworkId: string, pages: KeptPage[]) => Promise<string[]>) | null = null;

  provide(source: (ctx: Ctx, artworkId: string, pages: KeptPage[]) => Promise<string[]>): void {
    if (this.source) throw new Error('The ArtWork files are provided twice');
    this.source = source;
  }

  /** The kept files' ids, in the pages' order */
  keep(ctx: Ctx, artworkId: string, pages: KeptPage[]): Promise<string[]> {
    if (!this.source || !pages.length) return Promise.resolve([]);
    return this.source(ctx, artworkId, pages);
  }
}
