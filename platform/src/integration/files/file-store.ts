import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Env } from '../../config/env';
import { DomainError } from '../../core/domain-error';

/**
 * Where uploaded files are kept, behind one interface: the server's disk (dev and tests, FILE_STORAGE_DIR),
 * Cloudinary (private "authenticated" raw files: nobody opens them by URL, the platform streams them to a signed-in
 * user) or "disabled" (uploads refused). The Cloudinary adapter takes its `fetch` from outside, so the tests check
 * its signed requests without any network.
 */
export interface FileStore {
  readonly kind: 'disabled' | 'disk' | 'cloudinary';
  /** Keeps the bytes under the key (a fresh, unique key); answers the key as the store knows it */
  put(key: string, content: Buffer, mimeType: string): Promise<string>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

export const FILE_STORE = Symbol('FILE_STORE');

export class DisabledFileStore implements FileStore {
  readonly kind = 'disabled' as const;
  private refuse(): never {
    throw new DomainError('Files are not set up on this server (FILE_STORAGE=disabled)', 409);
  }
  async put(): Promise<string> { return this.refuse(); }
  async get(): Promise<Buffer> { return this.refuse(); }
  async remove(): Promise<void> { return this.refuse(); }
}

/** Keys are made by the platform (tenant / owner / random-name): a key that leaves the folder is never used */
export class DiskFileStore implements FileStore {
  readonly kind = 'disk' as const;
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private pathOf(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new DomainError('Not a stored file', 404);
    return full;
  }

  async put(key: string, content: Buffer): Promise<string> {
    const full = this.pathOf(key);
    await mkdir(path.dirname(full), { recursive: true });
    // wx: never over an existing file
    await writeFile(full, content, { flag: 'wx' });
    return key;
  }

  async get(key: string): Promise<Buffer> {
    try {
      return await readFile(this.pathOf(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new DomainError('The file is no longer in the store', 404);
      throw error;
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }
}

type Fetch = (url: string, init?: { method?: string; body?: FormData | string; headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

/**
 * Cloudinary's signature: SHA-1 of the parameters (all but file, api_key, resource_type, cloud_name) sorted by name as
 * name=value joined with &, followed by the API secret
 */
export const cloudinarySignature = (params: Record<string, string | number | boolean>, apiSecret: string): string => {
  const text = Object.keys(params).filter((k) => !['file', 'api_key', 'resource_type', 'cloud_name'].includes(k)).sort().map((k) => `${k}=${params[k]}`).join('&');
  return createHash('sha1').update(text + apiSecret).digest('hex');
};

export class CloudinaryFileStore implements FileStore {
  readonly kind = 'cloudinary' as const;

  constructor(
    private readonly settings: { cloudName: string; apiKey: string; apiSecret: string; folder: string },
    private readonly fetchImpl: Fetch = fetch as unknown as Fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private api(action: 'upload' | 'destroy' | 'download') {
    return `https://api.cloudinary.com/v1_1/${encodeURIComponent(this.settings.cloudName)}/raw/${action}`;
  }

  private signed(params: Record<string, string | number | boolean>) {
    const all = { ...params, timestamp: Math.floor(this.now() / 1000) };
    return { ...all, api_key: this.settings.apiKey, signature: cloudinarySignature(all, this.settings.apiSecret) };
  }

  private publicIdOf(key: string) {
    return `${this.settings.folder.replace(/^\/+|\/+$/g, '')}/${key}`;
  }

  async put(key: string, content: Buffer, mimeType: string): Promise<string> {
    const params = this.signed({ public_id: this.publicIdOf(key), type: 'authenticated', overwrite: false });
    const form = new FormData();
    for (const [k, v] of Object.entries(params)) form.append(k, String(v));
    form.append('file', new Blob([new Uint8Array(content)], { type: mimeType }), path.basename(key));
    const res = await this.fetchImpl(this.api('upload'), { method: 'POST', body: form });
    const answer = (await res.json().catch(() => ({}))) as { public_id?: string; error?: { message?: string } };
    if (!res.ok || !answer.public_id) throw new Error(`Cloudinary upload failed: ${answer.error?.message || `HTTP ${res.status}`}`);
    return answer.public_id;
  }

  /** A signed download link valid for a minute, fetched by the server (the user never sees it) */
  downloadUrl(storedKey: string): string {
    const params = this.signed({ public_id: storedKey, type: 'authenticated', expires_at: Math.floor(this.now() / 1000) + 60 });
    return `${this.api('download')}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString()}`;
  }

  async get(storedKey: string): Promise<Buffer> {
    const res = await this.fetchImpl(this.downloadUrl(storedKey));
    if (!res.ok) throw new DomainError('The file is no longer in the store', 404);
    return Buffer.from(await res.arrayBuffer());
  }

  async remove(storedKey: string): Promise<void> {
    const params = this.signed({ public_id: storedKey, type: 'authenticated', invalidate: true });
    const res = await this.fetchImpl(this.api('destroy'), { method: 'POST', body: new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    if (!res.ok) throw new Error(`Cloudinary delete failed: HTTP ${res.status}`);
  }
}

export const fileStoreFor = (env: Env): FileStore => {
  if (env.FILE_STORAGE === 'disk') return new DiskFileStore(env.FILE_STORAGE_DIR as string);
  if (env.FILE_STORAGE === 'cloudinary') {
    return new CloudinaryFileStore({ cloudName: env.CLOUDINARY_CLOUD_NAME as string, apiKey: env.CLOUDINARY_API_KEY as string, apiSecret: env.CLOUDINARY_API_SECRET as string, folder: env.CLOUDINARY_FOLDER });
  }
  return new DisabledFileStore();
};
