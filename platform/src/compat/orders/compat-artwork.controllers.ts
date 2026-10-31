import type { Type } from '@nestjs/common';
import { CompatArtworkController, CompatPublicArtworkController } from './artwork/compat-artwork.controller';

/** Phase S3, ArtWork and the client's public approval page (listed in compat-orders.module.ts) */
export const COMPAT_ARTWORK_CONTROLLERS: Type[] = [CompatArtworkController, CompatPublicArtworkController];
