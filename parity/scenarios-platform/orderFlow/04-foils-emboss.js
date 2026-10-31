/**
 * Foils / Emboss records and Job Sheet saves (problem 3, fixed in the current app 2026-10-29), on the platform: the
 * records are process steps of kind foils / emboss, one per ArtWork, made from the Job Sheet ("send to process
 * approval"). The team's save is the current app's: its entries, the draft status (draft: true; the current app's
 * foilsStatus draft) and the mode (details.front.mode / details.mode; its modeFront / mode), owner decision 2026-10-31.
 * A sheet save keeps what the foils / emboss team entered; an ArtWork taken off the sheet has its step cancelled with
 * the reason, never deleted.
 *
 * The sheets stay pending here: the platform edits only a pending sheet, and reopens a complete one only once its open
 * process steps are dealt with (owner decision: nothing reopened while a later document is open); the current app
 * saves its complete sheet.
 */
import { masters, orderToArtWork, jobSheetOf, rowOf, recordStatus } from './_chain.js';

export const title = 'Foils / Emboss records survive Job Sheet saves; removed artwork → record cancelled';

const stepsOf = async (t, kind, sheet) => (await t.api.ok.get(`/process-steps/by-sheet/${sheet.id}`)).steps.filter((s) => s.kind === kind);
const step = (t, s) => t.api.ok.get(`/process-steps/${s.id}`);
/** The mode the team set (a block reused makes it repeat too): a foils step's front side's, an emboss step's own */
const modeOf = (s) => (s.details.kind === 'foils' ? s.details.front.mode : s.details.mode);
const foilFacts = (s) => ({
  status: recordStatus(s.status), foilsStatus: s.status, modeFront: modeOf(s), foilsFrontDesc: s.details.front.description ?? '', cancelReason: s.cancelReason || null,
});

export const run = async (t) => {
  const m = await masters(t);

  // A: one artwork with foils; the foils team fills its step; the planner saves the sheet
  const a = await orderToArtWork(t, m, { foils: true });
  const sheetA = await jobSheetOf(t, m, [a], { complete: false });
  await t.api.ok.post('/process-steps', { jobSheetId: sheetA.id, kind: 'foils' });
  const [fresh] = await stepsOf(t, 'foils', sheetA);
  t.fact('foilsNew', foilFacts(await step(t, fresh)));
  // As the current app's foils team: the description, the draft status and the front mode (repeat)
  await t.api.ok.patch(`/process-steps/${fresh.id}`, { details: { front: { description: 'Gold foil on logo', mode: 'repeat' } }, draft: true });
  await t.api.ok.patch(`/job-sheets/${sheetA.id}`, { notes: 'changed only the notes' });
  const kept = await step(t, fresh);
  t.fact('foilsAfterSave', foilFacts(kept));
  t.check('a Job Sheet save keeps the foils team\'s entries', [kept.details.front.description, kept.status, modeOf(kept)], ['Gold foil on logo', 'draft', 'repeat']);

  // B: two artworks with foils; one is taken off the sheet
  const one = await orderToArtWork(t, m, { foils: true });
  const two = await orderToArtWork(t, m, { foils: true });
  const sheetB = await jobSheetOf(t, m, [one, two], { complete: false });
  await t.api.ok.post('/process-steps', { jobSheetId: sheetB.id, kind: 'foils' });
  const records = await stepsOf(t, 'foils', sheetB);
  for (const r of records) {
    await t.api.ok.patch(`/process-steps/${r.id}`, { details: { front: { description: 'typed by the foils team' } }, draft: true });
  }
  const recordOf = (o) => records.find((r) => r.artworkId === o.artWork.id);
  await t.api.ok.patch(`/job-sheets/${sheetB.id}`, { rows: [rowOf(one)] });
  const removed = await step(t, recordOf(two));
  const stays = await step(t, recordOf(one));
  t.fact('foilsRemovedArtwork', foilFacts(removed));
  t.fact('foilsOtherArtwork', foilFacts(stays));
  t.check('the removed artwork\'s record is kept, cancelled', [recordStatus(removed.status), removed.status], [3, 'cancelled']);
  t.check('the other record keeps its entries', [recordStatus(stays.status), stays.status, stays.details.front.description], [1, 'draft', 'typed by the foils team']);

  // Emboss: same rule
  const e = await orderToArtWork(t, m, { emboss: true });
  const sheetE = await jobSheetOf(t, m, [e], { complete: false });
  await t.api.ok.post('/process-steps', { jobSheetId: sheetE.id, kind: 'emboss' });
  const [emb] = await stepsOf(t, 'emboss', sheetE);
  const embNew = await step(t, emb);
  t.fact('embossNew', { status: recordStatus(embNew.status), embossStatus: embNew.status, mode: modeOf(embNew) });
  // As the current app's emboss team: the description and the mode (repeat); no draft status there
  await t.api.ok.patch(`/process-steps/${emb.id}`, { details: { description: 'Blind emboss on brand name', mode: 'repeat' } });
  await t.api.ok.patch(`/job-sheets/${sheetE.id}`, { notes: 'changed only the notes' });
  const embAfter = await step(t, emb);
  t.fact('embossAfterSave', { status: recordStatus(embAfter.status), embossStatus: embAfter.status, mode: modeOf(embAfter), embossDesc: embAfter.details.description });
  t.check('a Job Sheet save keeps the emboss team\'s entries', [embAfter.details.description, modeOf(embAfter)], ['Blind emboss on brand name', 'repeat']);
};
