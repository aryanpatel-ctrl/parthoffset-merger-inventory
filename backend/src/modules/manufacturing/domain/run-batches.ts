import { conversionOf, sourceOf, StepFacts } from './step-flow';

/**
 * A batch number per run (owner 2026-12-14, the flowchart's Production Run → Production Batch): each live entry of a
 * job's step is its own batch, named by its Operation Card and its row ("OPC-2026-27-0317/2"); the floor writes it on
 * the pallet tag. What each run took is linked to the runs of the step before it, first in, first out (the floor works
 * the oldest pallet first), as step-flow scales a step's take from its source; the last step's runs to the finished
 * goods batches its receipts made, the same way. Worked out when read, never stored: a reversed or corrected entry
 * changes the links at once. Rules only, no database
 */

export const runCode = (cardNumber: string, rowNo: number) => `${cardNumber}/${rowNo}`;

export interface RunFact {
  id: string;
  /** Its Operation Card */
  stepId: string;
  code: string;
  /** When it was entered: the order runs are worked in */
  at: number;
  good: number;
  waste: number;
  notAccounted: number;
}

export interface RunFrom { code: string; quantity: number }

const q3 = (n: number) => Math.round(n * 1000) / 1000;

/**
 * First in, first out: each demand (in order) takes from the supply (in order) until it has its quantity. What no
 * supply covers is left unlinked (an entry older than its source's, or figures typed out of step)
 */
export const fifo = (supply: { code: string; quantity: number }[], demand: { key: string; quantity: number }[]) => {
  const left = supply.map((s) => ({ ...s, quantity: q3(s.quantity) })).filter((s) => s.quantity > 0);
  const out = new Map<string, RunFrom[]>();
  let i = 0;
  for (const d of demand) {
    let want = q3(d.quantity);
    const from: RunFrom[] = [];
    while (want > 0 && i < left.length) {
      const take = q3(Math.min(want, left[i].quantity));
      if (take > 0) from.push({ code: left[i].code, quantity: take });
      left[i].quantity = q3(left[i].quantity - take);
      want = q3(want - take);
      if (left[i].quantity <= 0) i += 1;
    }
    out.set(d.key, from);
  }
  return out;
};

/**
 * Each run's source runs, in the source's output unit: a step's runs, in the order entered, take what they took (good,
 * waste and not accounted, in their unit in), counted back into the source's unit as step-flow scales it (planned in ÷
 * the source's planned out); its source's runs give their good × the source's conversion. A first step takes the paper
 * issued (none here: the job's paper batches say it)
 */
export const runLinks = (steps: StepFacts[], runs: RunFact[]) => {
  const links = new Map<string, RunFrom[]>();
  const byStep = (id: string) => runs.filter((r) => r.stepId === id).sort((a, b) => a.at - b.at);
  for (const source of steps) {
    const takers = steps.filter((s) => sourceOf(steps, s)?.id === source.id);
    if (!takers.length) continue;
    const gives = conversionOf(source);
    const supply = byStep(source.id).map((r) => ({ code: r.code, quantity: r.good * gives }));
    const demand = takers.flatMap((t) => byStep(t.id).map((r) => ({ key: r.id, at: r.at, quantity: (r.good + r.waste + r.notAccounted) / (source.plannedOut > 0 && t.plannedIn > 0 ? t.plannedIn / source.plannedOut : 1) })))
      .sort((a, b) => a.at - b.at);
    for (const [k, v] of fifo(supply, demand)) links.set(k, v);
  }
  return links;
};

/** The last steps (none takes from them): the ones whose runs the finished goods come from, by product (null: sheet-level) */
export const lastSteps = (steps: StepFacts[]) => steps.filter((s) => !steps.some((t) => sourceOf(steps, t)?.id === s.id));

/** A product's receipts (in order) linked to its last step's runs, in pieces */
export const receiptLinks = (last: StepFacts, runs: RunFact[], receipts: { key: string; quantity: number }[]) => {
  const gives = conversionOf(last);
  return fifo(runs.filter((r) => r.stepId === last.id).sort((a, b) => a.at - b.at).map((r) => ({ code: r.code, quantity: r.good * gives })), receipts);
};
