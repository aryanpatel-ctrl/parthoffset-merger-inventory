import { Doc, refId, text } from './core';
import type { Check, CheckCtx } from './reconcile';
import { presence } from './reconcile-checks';
import { isSendLog, PROCESSED_AS, PS, STEP_SOURCES, stepStatusOf } from './steps/process-steps';

const same = (c: CheckCtx, what: string, a: unknown, b: unknown) => {
  const norm = (v: unknown) => (v === undefined ? null : v instanceof Date ? v.toISOString() : v);
  if (JSON.stringify(norm(a)) !== JSON.stringify(norm(b))) c.diff(what, a, b);
};
const sourceSteps = (c: CheckCtx) => STEP_SOURCES.flatMap((s) => c.src.all(s.collection).map((d) => ({ s, d })));
const yes = (v: unknown) => ['yes', 'true', '1'].includes(String(v ?? '').trim().toLowerCase());

/**
 * Process steps: every printing plate, coating plate, die drawing, foils and emboss record is one step of its kind
 * (none more), registered once with its own PS number, its status as mapped, on its Job Sheet (and ArtWork) with the
 * flow sheet → step; its plates, extras, reference, foils sides and sends (rounds) as the current app has them
 */
export const processStepsChecks: Check[] = [
  {
    name: 'process steps',
    run: async (c) => {
      const all = sourceSteps(c);
      const rows = await presence(c, 'Process step', all.map((x) => ({ ...x.d, __c: x.s.collection })), 'process_steps', (d) => c.id(d.__c, d._id));
      const docs = await c.q(`select id, number, status from documents where doc_type = $1`, [PS]);
      const docById = new Map(docs.map((r) => [r.id, r]));
      if (docs.length !== all.length) c.diff('Process steps: documents registered', all.length, docs.length);
      const numbers = new Map<string, number>();
      for (const r of docs) numbers.set(String(r.number), (numbers.get(String(r.number)) ?? 0) + 1);
      for (const [n, k] of numbers) if (k > 1 || n === 'null') c.diff(`Process step number ${n}`, 'once', k);
      const links = new Set((await c.q(`select from_id, to_id from document_links where relation = $1`, [PROCESSED_AS])).map((l) => `${l.from_id}|${l.to_id}`));
      const rounds = await c.q('select step_id, count(*)::int as n from process_step_rounds group by step_id');
      const roundsOf = new Map(rounds.map((r) => [r.step_id, r.n]));
      for (const { s, d } of all) {
        const id = c.id(s.collection, d._id);
        const r = rows.get(id);
        const doc = docById.get(id);
        const at = `${s.collection} ${d._id}`;
        if (!r) continue;
        if (!doc) { c.diff(`${at}: registered`, 'yes', 'no'); continue; }
        same(c, `${at}: kind`, s.kind, r.kind);
        same(c, `${at}: status as mapped`, stepStatusOf(c.move, s.kind, d, s.statusField, at), doc.status);
        if (doc.status === 'cancelled' && !text(r.cancel_reason)) c.diff(`${at}: cancel reason`, 'given', null);
        same(c, `${at}: Job Sheet`, c.id('jobsheetpreparations', refId(d.jobCardNo)), r.sheet_id);
        if (!links.has(`${r.sheet_id}|${id}`)) c.diff(`${at}: flow Job Sheet → step`, PROCESSED_AS, 'missing');
        if (s.kind === 'foils' || s.kind === 'emboss') same(c, `${at}: ArtWork`, c.id('artworks', refId(d.artWorkId)), r.artwork_id);
        if (['sent', 'viewed', 'responded', 'correction_required', 'rejected'].includes(doc.status)) {
          c.note?.(`${doc.number} (${s.kind.replace(/_/g, ' ')}, ${String(doc.status).replace(/_/g, ' ')}): out with its vendor; the current app's tracking link is not moved: send it again from the platform`);
        }
        const sends = (d.plateLogs ?? []).filter(isSendLog).length;
        same(c, `${at}: sends (Sent n)`, sends, r.current_round);
        const moved = roundsOf.get(id) ?? 0;
        if (moved && moved !== sends) c.diff(`${at}: rounds`, sends, moved);
        const det = r.details as Doc;
        switch (s.kind) {
          case 'printing_plate':
            same(c, `${at}: front / back plates`, [Number(d.noOfFrontPlate ?? 0), Number(d.noOfBackPlate ?? 0)], [det.frontPlates, det.backPlates]);
            break;
          case 'coating_plate':
            same(c, `${at}: plates, extra plates`, [Number(d.noOfPlate ?? 0), Number(d.noOfExtraPlates ?? 0)], [det.plates, (det.extras ?? []).reduce((t: number, e: Doc) => t + e.count, 0)]);
            same(c, `${at}: colour code`, text(d.colorCode), det.colourCode);
            break;
          case 'die_drawing':
            same(c, `${at}: reference, revisions`, [text(d.reference), (d.correctionInformation?.information ?? []).length], [det.reference, (det.revisions ?? []).length]);
            break;
          case 'foils':
            same(c, `${at}: foils front / back`, [yes(d.foilsFront), yes(d.foilsBack)], [det.front?.on, det.back?.on]);
            break;
          case 'emboss':
            same(c, `${at}: description`, text(d.embossDesc), det.description);
            break;
        }
      }
    },
  },
];
