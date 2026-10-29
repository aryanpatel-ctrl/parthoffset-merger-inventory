/**
 * Foils / Emboss records and Job Sheet saves (problem 3, fixed 2026-10-29): a save keeps what the foils / emboss
 * team entered; an artwork taken off the sheet has its record cancelled with the reason, never deleted.
 */
import { idOf, rowsOf } from '../../lib/client.js';
import { masters, orderToArtWork, jobSheetOf, rowOf } from './_chain.js';

export const title = 'Foils / Emboss records survive Job Sheet saves; removed artwork → record cancelled';

const recordsOf = async (t, kind, sheet) => {
  const filter = encodeURIComponent(JSON.stringify({ jobCardNo: idOf(sheet) }));
  return rowsOf(await t.api.ok.get(`/${kind}?filter=${filter}&status=all&limit=50`));
};
const foilFacts = (f) => ({ status: f.status, foilsStatus: f.foilsStatus, modeFront: f.modeFront, foilsFrontDesc: f.foilsFrontDesc, cancelReason: f.cancelReason || null });

export const run = async (t) => {
  const m = await masters(t);

  // A: one artwork with foils; the foils team fills its record; the planner saves the sheet
  const a = await orderToArtWork(t, m, { foils: true });
  const sheetA = await jobSheetOf(t, m, [a], { foils: true });
  await t.api.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheetA)}`, { processType: 'foils' });
  const [fresh] = await recordsOf(t, 'foils', sheetA);
  t.fact('foilsNew', foilFacts(fresh));
  await t.api.ok.put(`/foils/${idOf(fresh)}`, { foilsFrontDesc: 'Gold foil on logo', foilsStatus: 'draft', modeFront: 'repeat' });
  await t.api.ok.patch(`/job-sheet-preparation/${idOf(sheetA)}`, { extraNotes: 'changed only the notes' });
  const [kept] = await recordsOf(t, 'foils', sheetA);
  t.fact('foilsAfterSave', foilFacts(kept));
  t.check('a Job Sheet save keeps the foils team\'s entries', [kept.foilsFrontDesc, kept.foilsStatus, kept.modeFront], ['Gold foil on logo', 'draft', 'repeat']);

  // B: two artworks with foils; one is taken off the sheet
  const one = await orderToArtWork(t, m, { foils: true });
  const two = await orderToArtWork(t, m, { foils: true });
  const sheetB = await jobSheetOf(t, m, [one, two], { foils: true });
  await t.api.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheetB)}`, { processType: 'foils' });
  const records = await recordsOf(t, 'foils', sheetB);
  for (const r of records) {
    await t.api.ok.put(`/foils/${idOf(r)}`, { foilsFrontDesc: 'typed by the foils team', foilsStatus: 'draft' });
  }
  const recordOf = (o) => records.find((r) => idOf(r.artWorkId) === idOf(o.artWork));
  await t.api.ok.patch(`/job-sheet-preparation/${idOf(sheetB)}`, { artWork: [idOf(one.artWork)], artWorkDetails: [rowOf(m, one, { foils: true })] });
  // By id: lists leave cancelled records out (they are in Reports → Cancelled Records)
  const byId = async (r) => { const res = await t.api.get(`/foils/${idOf(r)}`); return res.status === 200 ? (res.body?.data?.data || res.body?.data) : null; };
  const removed = await byId(recordOf(two));
  const stays = await byId(recordOf(one));
  t.fact('foilsRemovedArtwork', removed ? foilFacts(removed) : null);
  t.fact('foilsOtherArtwork', stays ? foilFacts(stays) : null);
  t.check('the removed artwork\'s record is kept, cancelled', removed ? [removed.status, removed.foilsStatus] : null, [3, 'cancelled']);
  t.check('the other record keeps its entries', stays ? [stays.status, stays.foilsStatus, stays.foilsFrontDesc] : null, [1, 'draft', 'typed by the foils team']);

  // Emboss: same rule
  const e = await orderToArtWork(t, m, { emboss: true });
  const sheetE = await jobSheetOf(t, m, [e], { emboss: true });
  await t.api.ok.post(`/job-sheet-preparation/send-to-process-approval/${idOf(sheetE)}`, { processType: 'emboss' });
  const [emb] = await recordsOf(t, 'emboss', sheetE);
  t.fact('embossNew', { status: emb.status, embossStatus: emb.embossStatus, mode: emb.mode });
  await t.api.ok.put(`/emboss/${idOf(emb)}`, { embossDesc: 'Blind emboss on brand name', mode: 'repeat' });
  await t.api.ok.patch(`/job-sheet-preparation/${idOf(sheetE)}`, { extraNotes: 'changed only the notes' });
  const [embAfter] = await recordsOf(t, 'emboss', sheetE);
  t.fact('embossAfterSave', { status: embAfter.status, embossStatus: embAfter.embossStatus, mode: embAfter.mode, embossDesc: embAfter.embossDesc });
  t.check('a Job Sheet save keeps the emboss team\'s entries', [embAfter.embossDesc, embAfter.mode], ['Blind emboss on brand name', 'repeat']);
};
