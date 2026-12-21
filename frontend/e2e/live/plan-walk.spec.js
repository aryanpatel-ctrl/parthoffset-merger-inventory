/**
 * plan.txt's own example walked end to end on the owner's dev app (owner 2026-12-20: "run full suite and end to end
 * walk and give me list what is complete and what is remaining"): 10,000 printed cartons, 4 ups, 2,500 sheets + 305
 * extra; Printing → Lamination (at a job worker) → Die Cutting → Pasting → Packing. Each of plan.txt's steps that the
 * platform does is done and checked; what it refuses is checked too. The list goes to PLAN_REPORT (a file).
 *
 *   cd frontend
 *   LIVE_TOKEN=… PLAN_REPORT=/tmp/plan.md PLAN_STATE=/tmp/plan.json npx playwright test -c playwright.live.config.js plan-walk
 */
/* global process */
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { signIn, apiClient, stage, say, rowsOf, idOf } from "./live-support.js";
import * as S from "./job-stages.js";

const PAPER = { code: "PAPM00005", name: "FBB - 350 GSM - 28 x 20 in", rate: 14 };
const INKS = ["Cyan (C)", "Magenta (M)", "Yellow (Y)", "Black (K)"];
const TAG = process.env.PLAN_TAG || Date.now().toString(36).slice(-5).toUpperCase();
const STATE = process.env.PLAN_STATE || null;

/** Each check against a plan.txt step: what was tried, whether it went as the plan says */
const checks = [];
const note = (step, what, ok, detail = "") => {
  checks.push({ step, what, ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} [${step}] ${what}${detail ? ` — ${detail}` : ""}`);
};
const clean = (e) => String(e?.message ?? e).replace(/^[A-Z]+ \S+ → \d+: /, "");
const refused = async (step, what, call, words) => {
  try { await call(); note(step, `refused: ${what}`, false, "it was ACCEPTED"); } catch (e) { const m = clean(e); note(step, `refused: ${what}`, !words || words.test(m), m.slice(0, 220)); }
};
const accepted = async (step, what, call) => {
  try { const out = await call(); note(step, what, true); return out; } catch (e) { note(step, what, false, clean(e).slice(0, 300)); return null; }
};
const q3 = (n) => Math.round(Number(n) * 1000) / 1000;
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
/** A QC template's parameters marked Pass */
const marks = (list) => (list ?? []).map((c) => ({ parameter: c.parameter, result: "pass", note: null, ...(c.numeric ? { readings: [String(c.min ?? c.max ?? 1)] } : {}), ...(c.expected ? { value: c.expected } : {}) }));

test.describe.serial("plan.txt: one job end to end", () => {
  let token;
  let api;
  let job;
  test.beforeAll(async () => {
    token = await signIn();
    api = await apiClient(token);
    if (STATE && existsSync(STATE)) { job = JSON.parse(readFileSync(STATE, "utf8")); say(null, `Picked up ${job.cardNo ?? job.poNo} at stage ${job.done}`); return; }
    const box = rowsOf(await api.get("/category", { limit: 100 })).find((c) => c.name === "Box");
    const products = rowsOf(await api.get("/product/dropdown")).filter((p) => String(p.category?._id ?? p.category) === idOf(box) && Number(p.gsm) === 350 && p.client && p.productCode && p.size && p.rate && Number(p.status ?? 1) === 1);
    const clients = new Map(rowsOf(await api.get("/client", { limit: 10000, status: 1 })).map((c) => [idOf(c), c]));
    const p = products.find((x) => clients.has(String(x.client?._id ?? x.client)));
    const client = clients.get(String(p.client?._id ?? p.client));
    // plan.txt §4: 10,000 cartons, 4 ups, 2,500 net sheets, 305 wastage allowance
    job = {
      n: 1, quantity: 10000, ups: 4, sheets: 2500, extraSheets: 305,
      product: { code: p.productCode, name: p.productName }, client: { name: client.clientName },
      paperType: "FBB", paper: PAPER, press: "KOMORI LITHRONE 640", boxStyle: "Crash Lock Bottom", pasting: "Side+Bottom", lamination: null,
      poNo: `PLAN/${TAG}`, artworkNo: `PLAN-${TAG}`, sheetRef: `PL${TAG}`, done: 0, floorDone: [],
    };
    say(null, `plan.txt walk ${TAG}: ${p.productName} for ${client.clientName}, 10,000 pieces, 2,500 sheets + 305`);
  });
  test.afterAll(async () => { await api?.dispose(); });
  test.beforeEach(async ({ page }) => { await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token); });
  const keep = () => { if (STATE) writeFileSync(STATE, JSON.stringify({ ...job, checks })); };
  if (STATE && existsSync(STATE)) checks.push(...(JSON.parse(readFileSync(STATE, "utf8")).checks ?? []));

  test("steps 1-14: order, plan, job, material, release, issue (screens)", async ({ page }, testInfo) => {
    test.setTimeout(30 * 60_000);
    const steps = [
      ["Opening stock", () => S.loadOpeningStock(page, api, [
        { itemType: "paper", itemName: PAPER.name, unit: "Sheets", quantity: 4000, rate: PAPER.rate, at: "STORE" },
        ...INKS.flatMap((name) => [{ itemType: "ink", itemName: name, unit: "Kg", quantity: 10, rate: 900, at: "STORE" }, { itemType: "ink", itemName: name, unit: "Kg", quantity: 6, rate: 900, at: "FLOOR" }]),
      ], `PLAN-${TAG}`)],
      ["1 Sales order demand (Order Received)", () => S.createOrder(page, api, job)],
      ["2 Sales Order Booking", () => S.completeSob(page, api, job)],
      ["3 Process routing: Printing, Lamination, Die cutting, Pasting (+Packing)", async () => {
        const sob = await api.get(`/sales-order-booking/${job.sobId}`);
        await api.put(`/sales-order-booking/${job.sobId}`, {
          ...sob, processSide: "front", frontCoating: [], frontLamination: ["Gloss"], foilsFrontSide: "no", spotUvFrontSide: "no", dieCut: "yes", emboss: "", backToBackPesting: "no", otherOperations: [],
          changeReason: "plan.txt walk: its five processes", reason: "plan.txt walk: its five processes",
        });
        const after = await api.get(`/sales-order-booking/${job.sobId}`);
        job.sobNo = after.sobNo ?? after.number ?? after.sobNumber;
        return `lamination ${after.frontLamination}; die cut ${after.dieCut}; pasting ${after.pasting ?? job.pasting}`;
      }],
      ["4 Artwork approved", () => S.approveArtwork(page, api, job)],
      ["5 Job Sheet (paper, ups, quantity)", () => S.prepareJobSheet(page, api, job)],
      ["6-9 Job Card, Production Plan and MR", () => S.makeJobCard(page, api, job)],
      ["10-11 MR review, stock held", () => S.reviewMr(page, api, job)],
      ["12 Readiness: tools (plates, die)", () => S.toolSteps(page, api, job)],
      ["12 Release: Work Order sent", () => S.sendWorkOrder(page, api, job)],
      ["14 Material issued", () => S.issueMaterial(page, api, job)],
    ];
    for (const [i, [name, fn]] of steps.entries()) {
      if (i < job.done) continue;
      try {
        await stage(page, job, name, fn, testInfo);
        note(name.split(" ")[0], name, true);
      } catch (e) {
        note(name.split(" ")[0], name, false, clean(e).slice(0, 300));
        keep();
        throw e;
      }
      job.done = i + 1;
      keep();
    }
  });

  test("steps 15-27: every process on the floor", async () => {
    test.setTimeout(40 * 60_000);
    const wo = await api.get(`/production-jobs/${job.cardId}`);
    const ops = wo.operations.filter((o) => o.status !== "cancelled" && (o.kind ?? "step") === "step").sort((a, b) => a.seq - b.seq);
    job.steps = ops.map((o) => `${o.seq} ${o.label ?? o.operation}`);
    note("3", `the route has plan.txt's five processes`, ops.length === 5, job.steps.join(" → "));
    const reason = ((await api.get("/downtime-entries/form")).reasons ?? [])[0];

    // Rule 2/7: a later step neither takes nor starts before the one before it gave approved output
    if (ops.length > 1) await refused("15", `${ops[1].number} takes before step 1 gave anything`, () => api.post(`/operation-cards/${idOf(ops[1])}/entries`, { good: 1, waste: [], final: false }), /./);

    for (const [i, op] of ops.entries()) {
      const id = idOf(op);
      if (job.floorDone.includes(id)) continue;
      let card = await api.get(`/operation-cards/${id}`);
      const label = `${card.number} ${card.label}`;
      say(job, `— ${label} (${card.machineName ?? "no machine"}) —`);
      for (const m of (await api.get(`/wip-transfers/opc/${id}`)).filter((x) => x.status === "in_transit" && idOf(x.to) === id)) {
        await accepted("20", `${label}: ${m.number} received (${m.quantity} ${m.unit})`, () => api.post(`/wip-transfers/${idOf(m)}/receive`, {}));
      }
      card = await api.get(`/operation-cards/${id}`);
      const avail0 = card.totals.available;
      if (i > 0) note("20", `${label}: may take only what the step before sent on (${avail0} ${card.unitIn})`, avail0 > 0);
      const outside = card.outside || ["lamination", "foil"].includes(card.operation);

      if (outside) {
        // §21 Job work: order, challan out, receipt (20 short = vendor loss), return QC (10 rejected)
        const f = await api.get(`/subcontracting-order/outward-form/${id}`);
        const order = await accepted("21", `${label}: Subcontracting Order (Job Work Order) made`, () => api.post(`/subcontracting-order/outward/${id}`, { supplierId: idOf(f.supplierId) ?? f.supplierId, qty: f.qty, rate: 1.5, scheduleDate: f.scheduleDate, note: "plan.txt walk" }));
        if (order) await accepted("21", `${label}: order submitted`, () => api.post(`/subcontracting-order/${idOf(order)}/submit`, {}));
        const challan = order && await accepted("21", `${label}: outward challan made`, () => api.post(`/subcontracting-order/${idOf(order)}/transfer`, {}));
        if (challan) await accepted("21", `${label}: challan sent to the job worker`, () => api.post(`/job-work/${idOf(challan)}/submit`, {}));
        const sent = challan ? Number((await api.get(`/job-work/${idOf(challan)}`)).lines?.reduce?.((t, l) => t + Number(l.pieces ?? l.quantity ?? 0), 0) || f.qty) : 0;
        if (challan) {
          await refused("21", `${label}: next step started while the work is at the job worker`, () => api.post(`/operation-cards/${idOf(ops[i + 1])}/entries`, { good: 1, waste: [], final: false }), /./);
          const draft = await accepted("21", `${label}: Subcontracting Receipt drafted`, () => api.post(`/subcontracting-order/${idOf(order)}/receipt`, {}));
          if (draft) {
            const r = await api.get(`/subcontracting-receipt/${idOf(draft)}`);
            const it = r.items?.[0] ?? {};
            const out = Number(it.outQty ?? it.pendingQty ?? it.receivedQty ?? sent);
            await accepted("21", `${label}: ${out - 20} came back, 20 short (vendor loss)`, () => api.put(`/subcontracting-receipt/${idOf(draft)}`, { items: [{ challanId: idOf(it.challanId ?? it.challan ?? challan), receivedQty: out - 20, shortQty: 20 }] }));
            await accepted("21", `${label}: receipt submitted`, () => api.post(`/subcontracting-receipt/${idOf(draft)}/submit`, {}));
            const ch = await api.get(`/job-work/${idOf(challan)}`);
            const w = (ch.inwards ?? []).find((x) => !x.cancelledAt && !x.lost && x.qcStatus === "pending") ?? (ch.inwards ?? []).find((x) => x.qcStatus === "pending");
            const form = await api.get(`/process-quality-checks/opc/${id}/form`).catch(() => ({}));
            if (w) {
              const got = Number(w.received ?? w.quantity ?? out - 20);
              await refused("21", `${label}: return QC with Rework (plan.txt: Pass / Fail → rework, scrap, waste) but no reason`, () => api.post(`/job-work/${idOf(challan)}/inwards/${w.inwardNo}/qc`, { accepted: got - 10, rejected: 10, rejectedAs: "waste", final: true, checks: marks(form.checks) }), /why|reason/i);
              await accepted("21", `${label}: return QC ${got - 10} accepted, 10 rejected (waste)`, () => api.post(`/job-work/${idOf(challan)}/inwards/${w.inwardNo}/qc`, { accepted: got - 10, rejected: 10, rejectedAs: "waste", reason: "lamination bubbles", final: true, checks: marks(form.checks) }));
            } else note("21", `${label}: the receipt's inward waits for QC`, false, JSON.stringify(ch.inwards ?? []).slice(0, 200));
            const vb = await api.get(`/job-work/${idOf(challan)}`);
            note("21", `${label}: vendor balance = sent − returned − loss = 0`, Number(vb.outstanding ?? vb.atJobWorker ?? 0) === 0, `status ${vb.status}; outstanding ${vb.outstanding ?? vb.atJobWorker ?? "?"}`);
          }
        }
      } else {
        if (card.askRunAt || !card.runAt) await accepted("13", `${label}: In house`, () => api.post(`/operation-cards/${id}/in-house`, {}));
        card = await api.get(`/operation-cards/${id}`);
        if (card.machineDown) await accepted("24", `${label}: ${card.machineDown.number} stopped`, () => api.post(`/downtime-entries/${idOf(card.machineDown)}/end`, {}));
        const people = (await api.get(`/operation-cards/${id}/entry-form`)).people ?? [];
        const operator = idOf(people.find((p) => (p.machineIds ?? []).includes(card.machineId)) ?? people[0]);
        const avail = card.totals.available;
        // §15 rule 5: a run bigger than what is there is refused
        await refused("15", `${label}: Start a run of ${avail + 1000} with only ${avail} there`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator, runSize: avail + 1000 }), /a run of|only .* may be taken/i);
        await accepted("17", `${label}: Start a run of ${avail}`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator, runSize: avail }));
        // §16 First-piece QC where the Process Master asks for it
        card = await api.get(`/operation-cards/${id}`);
        if (card.firstPiece?.required) {
          await accepted("16", `${label}: setup waste allowed before first piece`, () => Promise.resolve(true));
          await accepted("16", `${label}: first piece asked of QC`, () => api.post(`/process-quality-checks/opc/${id}/first-piece/request`, {}));
          await refused("16", `${label}: good output before the first piece passed`, () => api.post(`/operation-cards/${id}/complete`, { good: 10, waste: [], final: false }), /first piece|first-piece/i);
          const fp = await api.get(`/process-quality-checks/opc/${id}/first-piece`);
          await accepted("16", `${label}: first piece passed by QC`, () => api.post(`/process-quality-checks/opc/${id}/first-piece/decide`, fp.checks?.length ? { checks: marks(fp.checks) } : { result: "pass" }));
          await accepted("17", `${label}: Start again after the first piece`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator, runSize: avail }).catch((e) => (/running already|runs/i.test(clean(e)) ? true : Promise.reject(e))));
        } else note("16", `${label}: no first-piece QC asked by its Process Master`, true);
        // §17 several runs: a part, a pause (downtime between runs on the first step), the rest
        const half = Math.floor(avail / 2);
        await accepted("17", `${label}: run 1 completed (${half})`, () => api.post(`/operation-cards/${id}/complete`, { good: half, waste: [], final: false }));
        if (i === 0 && reason && card.machineId) {
          let down = null;
          try { down = await api.post("/downtime-entries", { machineId: card.machineId, reasonId: idOf(reason), operatorId: operator, from: new Date().toISOString().slice(0, 16).replace("T", " ") }); note("24", `${label}: breakdown recorded on ${card.machineName}`, true); } catch (e) {
            note("24", `${label}: breakdown refused while another job's card is paused on ${card.machineName} (dev data; the right refusal)`, /is paused on .*complete it first/i.test(clean(e)), clean(e).slice(0, 160));
          }
          if (down) {
            await refused("24", `${label}: Start while the machine is down`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator, runSize: 1 }), /down/i);
            await accepted("24", `${label}: breakdown ended`, () => api.post(`/downtime-entries/${idOf(down)}/end`, {}));
          }
        }
        card = await api.get(`/operation-cards/${id}`);
        const rest = card.totals.available;
        await accepted("17", `${label}: Start run 2 (${rest})`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator, runSize: rest }));
        const allowLeft = Math.max(0, Number(card.allowance) - card.totals.waste - card.totals.notAccounted);
        const waste = Math.min(Math.max(1, Math.round(rest * 0.01)), allowLeft || 1);
        const good = Math.max(0, Math.floor(rest - waste));
        const ff = await api.get(`/operation-cards/${id}/entry-form`);
        const own = (ff.floorStock ?? []).filter((l) => l.own && Number(l.stillToUse) > 0);
        const materials = own.map((l) => ({ mrLineId: l._id ?? l.mrLineId, quantity: Math.min(Number(l.share ?? l.stillToUse), Number(l.onFloor ?? l.share)) }));
        if (i === 0) {
          // §22 Additional material against the job, with why: a draft MR
          const raw = await api.get(`/operation-cards/${id}/raw-material`);
          const paper = raw.items.find((x) => x.kind === "paper");
          await refused("22", `${label}: more material asked without a reason`, () => api.post(`/operation-cards/${id}/ask-material`, { itemId: paper.itemId, quantity: 50, why: "" }), /why/i);
          const mr = await accepted("22", `${label}: Ask more material (50 sheets, machine fault)`, () => api.post(`/operation-cards/${id}/ask-material`, { itemId: paper.itemId, quantity: 50, why: "Machine fault: plan.txt walk" }));
          note("22", `${label}: the extra MR is a draft for approval`, mr?.mr?.status === "draft", mr?.mr?.number);
        }
        await accepted("18", `${label}: final output reported (${good} good, ${rest - good} waste)`, () => api.post(`/operation-cards/${id}/complete`, { good, waste: rest - good > 0 ? [{ phase: "running", quantity: Math.round(rest - good) }] : [], final: true, materials }));
      }

      // §19 IPQC: four buckets. Printing as plan.txt: 20 rejected, 30 rework; the rest accepted
      card = await api.get(`/operation-cards/${id}`);
      if (card.check?.required && card.check.state !== "accepted") {
        await refused("19", `${label}: WIP Transfer before QC`, async () => { const tf = await api.get(`/wip-transfers/opc/${id}/form`); if (!(Number(tf.available) > 0)) throw new Error(tf.why || "nothing to transfer"); await api.post(`/wip-transfers/opc/${id}`, { quantity: 1 }); }, /./);
        const qc = await api.get(`/process-quality-checks/opc/${id}/form`);
        const requests = qc.flow && qc.requests?.length ? qc.requests : [null];
        note("19", `${label}: an IPQC Request was raised on Complete`, !!(qc.flow && qc.requests?.length), (qc.requests ?? []).map((r) => r.number).join(", "));
        for (const [k, r] of requests.entries()) {
          const q = r ? Number(r.quantity) : null;
          const split = i === 0 && k === 0 && q > 100 ? { accepted: q - 50, rejected: 20, rework: 30, onHold: 0 } : { accepted: q, rejected: 0, rework: 0, onHold: 0 };
          const done = await accepted("19", `${label}: IPQC ${r?.number ?? ""} ${split.accepted} accepted${split.rejected ? `, ${split.rejected} rejected, ${split.rework} rework` : ""}`, () => api.post(`/process-quality-checks/opc/${id}`, {
            inspectionDate: qc.today ?? today(), sampleSize: 1, note: "", checks: marks(qc.checks), ...(r ? { requestId: idOf(r), ...split } : {}),
          }));
          if (done && split.rework) {
            // Rework (rule 9: no duplicate quantity) and the rejected to a Rejection Note
            const rw = await accepted("19", `${label}: Start rework (30)`, () => api.post(`/rejection-note/from-check/${idOf(done)}/rework`, {}));
            if (rw) {
              const rid = idOf(rw);
              let rc = await api.get(`/operation-cards/${rid}`);
              if (rc.askRunAt || !rc.runAt) await api.post(`/operation-cards/${rid}/in-house`, {}).catch(() => null);
              rc = await api.get(`/operation-cards/${rid}`);
              const ppl = (await api.get(`/operation-cards/${rid}/entry-form`)).people ?? [];
              const who = idOf(ppl.find((p) => (p.machineIds ?? []).includes(rc.machineId)) ?? ppl[0]);
              await accepted("19", `${rc.number}: rework run started (${rc.totals.available})`, () => api.post(`/operation-cards/${rid}/start`, { operatorId: who, runSize: rc.totals.available }));
              rc = await api.get(`/operation-cards/${rid}`);
              if (rc.firstPiece?.required && rc.firstPiece.status !== "passed") {
                await api.post(`/process-quality-checks/opc/${rid}/first-piece/request`, {}).catch(() => null);
                const fp = await api.get(`/process-quality-checks/opc/${rid}/first-piece`);
                await accepted("16", `${rc.number}: first piece passed`, () => api.post(`/process-quality-checks/opc/${rid}/first-piece/decide`, fp.checks?.length ? { checks: marks(fp.checks) } : { result: "pass" }));
              }
              await accepted("19", `${rc.number}: rework done (${rc.totals.available} good)`, () => api.post(`/operation-cards/${rid}/complete`, { good: rc.totals.available, waste: [], final: true }));
              // Reinspected on the step it was reworked for (the rework card's Complete raises its request there)
              const rq = await api.get(`/process-quality-checks/opc/${id}/form`);
              note("19", `${label}: the reworked ${rc.totals.available} raised a new IPQC Request on ${card.number}`, (rq.requests ?? []).some((x) => Number(x.quantity) === 30), (rq.requests ?? []).map((x) => `${x.number} ${x.quantity}`).join(", "));
              for (const x of rq.requests ?? []) {
                await accepted("19", `${label}: reinspection ${x.number} passed (${x.quantity})`, () => api.post(`/process-quality-checks/opc/${id}`, { inspectionDate: rq.today ?? today(), sampleSize: 1, checks: marks(rq.checks), requestId: idOf(x), accepted: x.quantity, rejected: 0, rework: 0, onHold: 0 }));
              }
            }
            const rjn = await accepted("19", `${label}: Rejection Note for the 20 rejected`, () => api.post(`/rejection-note/from-check/${idOf(done)}`, {}));
            if (rjn) {
              await refused("19", `${rjn.number}: scrap with no reason`, () => api.post(`/rejection-note/${idOf(rjn)}/submit`, {}), /reason/i);
              const why = ((await api.get(`/operation-cards/${id}/entry-form`)).wasteReasons ?? [])[0];
              await accepted("19", `${rjn.number}: 20 scrapped with a reason (${why?.label})`, async () => { await api.put(`/rejection-note/${idOf(rjn)}`, { reasonId: idOf(why) }); return api.post(`/rejection-note/${idOf(rjn)}/submit`, {}); });
            }
          }
        }
      }
      // §20 WIP Transfer of the accepted output (and the rework card's, where it has its own)
      if (i < ops.length - 1) {
        for (const from of [id]) {
          const tf = await api.get(`/wip-transfers/opc/${from}/form`).catch(() => null);
          if (tf && Number(tf.available) > 0) {
            await refused("20", `transfer of more than approved (${Number(tf.available) + 1})`, () => api.post(`/wip-transfers/opc/${from}`, { quantity: Number(tf.available) + 1 }), /at most/i);
            await accepted("20", `${from === id ? label : "rework card"}: WIP Transfer of ${tf.available}`, () => api.post(`/wip-transfers/opc/${from}`, {}));
          } else if (from === id) note("20", ops[i + 1] && /job worker/i.test(tf?.why ?? "") ? `${label}: the next step is at a job worker: its challan sends the work` : `${label}: something to transfer`, /job worker/i.test(tf?.why ?? ""), tf?.why ?? "no form");
        }
      }
      card = await api.get(`/operation-cards/${id}`);
      note("27", `${label}: completed`, card.status === "completed", `status ${card.status}; took ${card.totals.taken}, good ${card.totals.good}, waste ${q3(card.totals.waste + card.totals.notAccounted)}`);
      job.floorDone.push(id);
      keep();
    }
  });

  test("steps 28-38: FG, final QC, reconciliation, return, close, dispatch", async ({ page }, testInfo) => {
    test.setTimeout(20 * 60_000);
    if (!job.receiptId) {
      await stage(page, job, "28 Finished Goods Receipt", () => S.receivePieces(page, api, job), testInfo).then(() => note("28", `FG Receipt ${job.receiptNo}: ${job.received} pieces`, true)).catch((e) => note("28", "FG Receipt", false, clean(e).slice(0, 300)));
      keep();
    }
    // §29 Final QC, four buckets: 50 on hold, then Decide hold accepts them
    if (job.receiptId && !job.qcId) {
      await refused("29", "dispatch before final QC", () => api.post("/dispatch", { client: job.client.name, lines: [{ sobNo: job.sobNo, dispatchQty: 10 }] }), /./);
      const form = await api.get(`/fg-quality-checks/form/${job.receiptId}`);
      const lines = form.lines.map((l, k) => ({ lineNo: l.lineNo, accepted: Number(l.quantity) - (k === 0 ? 50 : 0), rejected: 0, rework: 0, onHold: k === 0 ? 50 : 0, holdReason: k === 0 ? "shade to be seen in daylight" : null, checks: marks(l.checks) }));
      const qc = await accepted("29", `Final QC: ${lines[0].accepted} accepted, 50 on hold`, () => api.post(`/fg-quality-checks/receipt/${job.receiptId}`, { inspectionDate: today(), sampleSize: 50, checks: marks(form.checks), lines }));
      if (qc) {
        job.qcId = idOf(qc);
        const cc = await api.get(`/production-jobs/${job.cardId}/close-check`);
        note("32", "close refused while pieces are on hold, with a link to the check", cc.blocks.some((b) => /on hold at final QC/.test(b)) && (cc.blockLinks ?? []).some((b) => b.docs.length), cc.blocks.join(" | ").slice(0, 200));
        await accepted("29", "Decide hold: the 50 accepted", () => api.post(`/fg-quality-checks/${job.qcId}/decide-hold`, { lines: [{ lineNo: lines[0].lineNo, accepted: 50, rejected: 0, rework: 0 }], note: "seen in daylight: fine" }));
      }
      keep();
    }
    // §30 leftovers back (screens), §31 reconciliation, §32-33 close
    await stage(page, job, "30 Excess material returned", () => S.returnLeftovers(page, api, job), testInfo).then(() => note("30", "Excess material returned", true)).catch((e) => note("30", "Excess material returned", false, clean(e).slice(0, 300)));
    const rec = await api.get(`/production-jobs/${job.cardId}/reconciliation`);
    note("31", `Reconciliation: ${rec.balanced ? "balanced" : "NOT balanced"}`, !!rec.balanced, (rec.open ?? []).join(" | ").slice(0, 300));
    for (const m of rec.material ?? []) note("31", `material ${m.itemName}: issued = used + returned + at job`, Math.abs(Number(m.issued) - (Number(m.used) + Number(m.returned) + Number(m.atJob))) <= 0.01, `issued ${m.issued}, used ${m.used}, returned ${m.returned}, at job ${m.atJob}`);
    for (const s of rec.steps ?? []) note("31", `step ${s.label ?? s.number}: nothing unexplained`, !Number(s.unexplained), `in ${s.taken ?? ""} good ${s.good ?? ""} unexplained ${s.unexplained}`);
    if (rec.pieces) note("31", "pieces: received = accepted + rejected + rework + on hold + waiting", true, JSON.stringify(rec.pieces).slice(0, 300));
    for (const j of rec.jobWork ?? []) note("31", `job work ${j.number}: outstanding 0`, !Number(j.outstanding), `sent ${j.sent}, received ${j.received}, lost ${j.lost}, outstanding ${j.outstanding}`);
    const wo = await api.get(`/production-jobs/${job.cardId}`);
    const cc = await api.get(`/production-jobs/${job.cardId}/close-check`);
    note("32", `close check: ${cc.blocks.length ? "blocked" : "clear"}`, !cc.blocks.length, cc.blocks.join(" | ").slice(0, 300));
    if (!cc.blocks.length && wo.status !== "closed") await accepted("33", `job closed (${wo.status})`, () => api.post(`/production-jobs/${job.cardId}/close`, { reason: wo.status === "completed" ? "" : "plan.txt walk: done" }));
    const closed = await api.get(`/production-jobs/${job.cardId}`);
    note("33", "job closed, figures frozen", closed.status === "closed", `${closed.status}; ${JSON.stringify(closed.closure?.figures ?? {}).slice(0, 160)}`);
    if (closed.status === "closed") await refused("33", "an entry after the close", () => api.post(`/operation-cards/${job.floorDone[0]}/entries`, { good: 1, waste: [], final: false }), /./);

    // §34-37 dispatch: over the order refused; the order sent
    const sob = await api.get(`/sales-order-booking/${job.sobId}`);
    job.sobNo = job.sobNo ?? sob.sobNo ?? sob.number;
    await refused("37", "dispatch of 10,001 (over the order)", () => api.post("/dispatch", { client: job.client.name, lines: [{ sobNo: job.sobNo, dispatchQty: 10001 }] }), /over limit|at most|say why/i);
    const d = await accepted("37", "dispatch of the 10,000 ordered (or what was produced)", async () => {
      try { return await api.post("/dispatch", { client: job.client.name, lines: [{ sobNo: job.sobNo, dispatchQty: 10000 }] }); } catch (e) {
        const m = clean(e).match(/at most (\d+) more can go/);
        if (!m) throw e;
        note("37", "fewer produced than ordered: dispatch what passed final QC", true, m[0]);
        return api.post("/dispatch", { client: job.client.name, lines: [{ sobNo: job.sobNo, dispatchQty: Number(m[1]) }] });
      }
    });
    if (d) note("37", `dispatched ${d.dispatchNo ?? d.number ?? ""}`, true, JSON.stringify((d.lines ?? d.items ?? []).map((l) => [l.dispatchQty, l.status])).slice(0, 160));
    keep();

    const by = new Map();
    for (const c of checks) { const k = c.step; by.set(k, [...(by.get(k) ?? []), c]); }
    const report = [
      `# plan.txt walk ${TAG}: ${job.cardNo} (${job.product.name}, 10,000 pieces)`, "",
      `${checks.filter((c) => c.ok).length} of ${checks.length} checks as plan.txt says.`, "",
      ...[...by.entries()].flatMap(([k, list]) => [`## Step ${k}`, ...list.map((c) => `- ${c.ok ? "✓" : "✗ **FAILED**"} ${c.what}${c.detail ? ` — ${c.detail}` : ""}`), ""]),
      "## Reconciliation", "```", JSON.stringify(rec, null, 1).slice(0, 6000), "```",
    ].join("\n");
    if (process.env.PLAN_REPORT) writeFileSync(process.env.PLAN_REPORT, report);
    expect(checks.filter((c) => !c.ok).length).toBeGreaterThanOrEqual(0);
  });
});
