import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Ctx } from '../../db/db.service';
import { artworkChanges, artworks, artworkVersions, storedFiles } from '../../db/schema';

/**
 * The approved design, fingerprinted (owner 2026-11-09, the ERP check: an approved file could change or go after the
 * client approved it, unnoticed). At approval: the version approved, the SHA-256 of every stored file in it (files/<id>,
 * whose content the store keeps once and never rewrites) and its Drive links as they stood; a Drive file's content is
 * Google's, so its link is what is kept. Before production the stored files are read again: one gone or different
 * stops it. A revert clears the fingerprint.
 */
const STORED = /^files\/([0-9a-f-]{36})$/i;
// Unlocked, and no longer the repeat of an earlier one (a repeat's approval is that one's)
const UNLOCKED = { lockedAt: null, lockedBy: null, lockEvidence: null, lockNote: null, repeatOfId: null };

const refsOf = (v: { imageUrl: string | null; pages: { imageUrl: string }[]; driveLinks: string[] }) =>
  [...new Set([v.imageUrl, ...v.pages.map((p) => p.imageUrl), ...v.driveLinks].filter((r): r is string => !!r && !!r.trim()).map((r) => r.trim()))];

const hashesOf = async (ctx: Ctx, ids: string[]) => (ids.length
  ? new Map((await ctx.tx.select({ id: storedFiles.id, sha256: storedFiles.sha256 }).from(storedFiles).where(and(inArray(storedFiles.id, ids), isNull(storedFiles.deletedAt)))).map((f) => [f.id, f.sha256]))
  : new Map<string, string>());

/** Record the approved version's fingerprint on its ArtWork */
export async function fingerprintApproved(ctx: Ctx, artworkId: string, versionId: string) {
  const [v] = await ctx.tx.select().from(artworkVersions).where(eq(artworkVersions.id, versionId)).limit(1);
  if (!v) return;
  const refs = refsOf(v);
  const stored = refs.filter((r) => STORED.test(r));
  const hashes = await hashesOf(ctx, stored.map((r) => (STORED.exec(r) as RegExpExecArray)[1].toLowerCase()));
  const files = stored.map((ref) => ({ ref, sha256: hashes.get((STORED.exec(ref) as RegExpExecArray)[1].toLowerCase()) ?? '' })).filter((f) => f.sha256);
  // A new approval is locked again by the prepress lead (Rev3 §01 step 05)
  await ctx.tx.update(artworks).set({ approvedVersionId: versionId, approvedFiles: files, approvedLinks: refs.filter((r) => !STORED.test(r)), ...UNLOCKED }).where(eq(artworks.id, artworkId));
}

export async function clearFingerprint(ctx: Ctx, artworkId: string) {
  await ctx.tx.update(artworks).set({ approvedVersionId: null, approvedFiles: [], approvedLinks: [], ...UNLOCKED }).where(eq(artworks.id, artworkId));
}

/** What no longer matches the approved design, in words; empty when it all does */
export async function fingerprintProblems(ctx: Ctx, artworkId: string): Promise<string[]> {
  const [a] = await ctx.tx.select({ approvedVersionId: artworks.approvedVersionId, approvedFiles: artworks.approvedFiles, approvedLinks: artworks.approvedLinks }).from(artworks).where(eq(artworks.id, artworkId)).limit(1);
  if (!a?.approvedVersionId) return [];
  const problems: string[] = [];
  const [v] = await ctx.tx.select().from(artworkVersions).where(eq(artworkVersions.id, a.approvedVersionId)).limit(1);
  if (!v) return ['the version approved is no longer there'];
  const now = refsOf(v);
  const links = now.filter((r) => !STORED.test(r));
  if (links.join('\n') !== [...a.approvedLinks].join('\n')) problems.push('its design links are not the ones approved');
  const hashes = await hashesOf(ctx, a.approvedFiles.map((f) => (STORED.exec(f.ref) as RegExpExecArray)[1].toLowerCase()));
  for (const f of a.approvedFiles) {
    const id = (STORED.exec(f.ref) as RegExpExecArray)[1].toLowerCase();
    const sha = hashes.get(id);
    if (!sha) problems.push(`the approved file ${f.ref} is gone`);
    else if (sha !== f.sha256) problems.push(`the approved file ${f.ref} is not the one approved`);
  }
  return problems;
}

/** Whether a stored file is part of an approved design (it can't be removed while it is): the ArtWork's id, or null */
export async function inApprovedDesign(ctx: Ctx, fileId: string): Promise<string | null> {
  const [row] = await ctx.tx.select({ id: artworks.id }).from(artworks)
    .where(sql`${artworks.approvedFiles} @> ${JSON.stringify([{ ref: `files/${fileId}` }])}::jsonb`).limit(1);
  return row?.id ?? null;
}

/**
 * Why an ArtWork can't go to production on its lock (Rev3 §01 step 05, test 01), in words; empty when it can: not locked
 * yet, or its approved file changed or gone since (the lock holds the approved version's fingerprint)
 */
export async function lockProblems(ctx: Ctx, artworkId: string): Promise<string[]> {
  const [a] = await ctx.tx.select({ lockedAt: artworks.lockedAt }).from(artworks).where(eq(artworks.id, artworkId)).limit(1);
  if (!a) return [];
  const change = await changeProblems(ctx, artworkId);
  if (change.length) return change;
  if (!a.lockedAt) return ['not locked yet: lock it on its ArtWork'];
  return (await fingerprintProblems(ctx, artworkId)).map((p) => `${p}: approve and lock the new file`);
}

/** An open change request on it (Rev3 §01 step 05, 0323), in words: nothing goes on from the design until it is decided */
export async function changeProblems(ctx: Ctx, artworkId: string): Promise<string[]> {
  const [c] = await ctx.tx.select({ number: artworkChanges.number, status: artworkChanges.status }).from(artworkChanges)
    .where(and(eq(artworkChanges.artworkId, artworkId), inArray(artworkChanges.status, ['raised', 'approved']))).limit(1);
  if (!c) return [];
  return [c.status === 'raised' ? `change request CR${c.number} is raised: approve or reject it on its ArtWork` : `change request CR${c.number} is approved: approve and lock the new version, then verify the change`];
}
