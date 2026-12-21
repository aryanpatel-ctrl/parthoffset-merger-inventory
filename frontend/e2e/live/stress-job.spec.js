/**
 * One job with as many processes as the factory runs, from its order to its leftovers, tested the hard way (owner
 * 2026-12-04: "take one job card with more and more processes, do all the tests in a strong way, try to break it, and
 * at the end track everything"). On the owner's dev app:
 *
 *   - the order, its SOB, artwork, Job Sheet, Job Card with its Production Plan and MR, the MR's review, the tool steps,
 *     the Work Order sent and its material issued: on the screens (job-stages.js), except the SOB's long process list,
 *     set through the SOB's own save (front and back printing, coating, lamination, foil, spot UV, emboss, die cut,
 *     pasting, back to back, sorting; packing comes by itself);
 *   - every step on the floor through the calls its buttons make, each one first attacked: more than it may take, a final
 *     entry too early, Start with no operator, Start twice, a desk entry or a downtime while it runs, a Pause with a
 *     breakdown reason, a Complete for too much or for less than nothing; then worked as a floor does it: a part done,
 *     the part reversed and done again, a downtime in between, the rest with its waste (once over the allowance, with its
 *     reason, and more paper asked); an outside step through its Subcontracting Order, challan and Complete; each check
 *     the Process Master asks for;
 *   - the pieces received, inspected and the leftovers returned (screens);
 *   - the tracking: each step's figures, the chain (what a step took is what the one before it gave), the raw material
 *     account, the time, and nothing left running or waiting to be closed. Written to STRESS_REPORT (a file).
 *
 *   cd frontend
 *   LIVE_TOKEN=… STRESS_REPORT=/tmp/stress.md npx playwright test -c playwright.live.config.js stress-job
 */
/* global process */
import { writeFileSync, existsSync, readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { signIn, apiClient, stage, say, rowsOf, idOf } from "./live-support.js";
import * as S from "./job-stages.js";

const PAPER = { code: "PAPM00005", name: "FBB - 350 GSM - 28 x 20 in", rate: 14 };
const INKS = ["Cyan (C)", "Magenta (M)", "Yellow (Y)", "Black (K)"];
const COATING_MATERIAL = process.env.STRESS_COATING_MATERIAL || "Aqueous Gloss Varnish";
const TAG = process.env.STRESS_TAG || Date.now().toString(36).slice(-5).toUpperCase();
const STATE = process.env.STRESS_STATE || null;

/** Every check made: what was tried, what was expected, what happened */
const checks = [];
const note = (what, ok, detail = "") => {
  checks.push({ what, ok, detail });
  console.log(`  ${ok ? "✓" : "✗"} ${what}${detail ? ` — ${detail}` : ""}`);
};
/** A call that must be refused (and with which words) */
const refused = async (what, call, words) => {
  try {
    await call();
    note(`refused: ${what}`, false, "it was ACCEPTED");
  } catch (e) {
    const msg = String(e.message).replace(/^[A-Z]+ \S+ → \d+: /, "");
    const ok = !words || words.test(msg);
    note(`refused: ${what}`, ok, msg.slice(0, 200));
  }
};
const accepted = async (what, call) => {
  try {
    const out = await call();
    note(what, true);
    return out;
  } catch (e) {
    note(what, false, String(e.message).slice(0, 300));
    return null;
  }
};
const q3 = (n) => Math.round(Number(n) * 1000) / 1000;
const pad = (x) => String(x).padStart(2, "0");
const nowLocal = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };

test.describe.serial("Stress: one job with many processes", () => {
  let token;
  let api;
  let job;
  test.beforeAll(async () => {
    token = await signIn();
    api = await apiClient(token);
    if (STATE && existsSync(STATE)) {
      job = JSON.parse(readFileSync(STATE, "utf8"));
      say(null, `Picked up ${job.cardNo ?? job.poNo} at stage ${job.done}`);
      return;
    }
    // One active 350 GSM Box product with its client
    const box = rowsOf(await api.get("/category", { limit: 100 })).find((c) => c.name === "Box");
    const products = rowsOf(await api.get("/product/dropdown")).filter((p) => String(p.category?._id ?? p.category) === idOf(box) && Number(p.gsm) === 350 && p.client && p.productCode && p.size && p.rate && Number(p.status ?? 1) === 1);
    const clients = new Map(rowsOf(await api.get("/client", { limit: 10000, status: 1 })).map((c) => [idOf(c), c]));
    const p = products.find((x) => clients.has(String(x.client?._id ?? x.client)));
    const client = clients.get(String(p.client?._id ?? p.client));
    const quantity = 6000;
    const ups = 6;
    const sheets = Math.ceil(quantity / ups);
    job = {
      n: 1, quantity, ups, sheets, extraSheets: Math.ceil(sheets * 0.35),
      product: { code: p.productCode, name: p.productName }, client: { name: client.clientName },
      paperType: "FBB", paper: PAPER, press: "KOMORI LITHRONE 640", boxStyle: "Crash Lock Bottom", pasting: "Side+Bottom", lamination: null,
      poNo: `STRESS/${TAG}`, artworkNo: `STRESS-${TAG}`, sheetRef: `ST${TAG}`, done: 0,
    };
    say(null, `Stress job ${TAG}: ${p.productName} for ${client.clientName}, ${quantity} pieces, ${sheets} sheets + ${job.extraSheets} extra`);
  });
  test.afterAll(async () => { await api?.dispose(); });
  test.beforeEach(async ({ page }) => { await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token); });
  const keep = () => { if (STATE) writeFileSync(STATE, JSON.stringify(job)); };

  test("order to material issue, on the screens", async ({ page }, testInfo) => {
    test.setTimeout(30 * 60_000);
    const steps = [
      ["Opening stock", () => S.loadOpeningStock(page, api, [
        { itemType: "paper", itemName: PAPER.name, unit: "Sheets", quantity: Math.ceil((job.sheets + job.extraSheets) * 1.6), rate: PAPER.rate, at: "STORE" },
        ...INKS.flatMap((name) => [{ itemType: "ink", itemName: name, unit: "Kg", quantity: 10, rate: 900, at: "STORE" }, { itemType: "ink", itemName: name, unit: "Kg", quantity: 6, rate: 900, at: "FLOOR" }]),
        // The coating's varnish (owner 2026-12-10: calculated from Master › Coating & Lamination onto the MR): the
        // coating step starts only once it is on the floor (a floor item, as the inks: kept there, topped up from the store)
        { itemType: "ink", itemName: COATING_MATERIAL, unit: "Kg", quantity: 20, rate: 320, at: "STORE" },
        { itemType: "ink", itemName: COATING_MATERIAL, unit: "Kg", quantity: 10, rate: 320, at: "FLOOR" },
      ], `STRESS-${TAG}`)],
      ["1 Order Received", () => S.createOrder(page, api, job)],
      ["2 Sales Order Booking (screens)", () => S.completeSob(page, api, job)],
      ["2b Every process on the SOB", async () => {
        const sob = await api.get(`/sales-order-booking/${job.sobId}`);
        // A coating with no plate of its own (no extra tool step)
        const coatings = rowsOf(await api.get("/coating/dropdown").catch(() => [])).filter((c) => c.status !== 0 && c.name !== "No").sort((a, b) => Number(a.needsPlate) - Number(b.needsPlate));
        const embossTypes = rowsOf(await api.get("/emboss-type/dropdown").catch(() => []));
        const body = {
          ...sob,
          processSide: "both",
          printingBackSide: { colors: { c: false, m: false, y: false, k: true, pantone: false }, pantoneInkCodes: [] },
          frontCoating: coatings[0] ? [idOf(coatings[0])] : [],
          frontLamination: ["Gloss"],
          foilsFrontSide: "yes", foilsFrontSideDetails: ["golden"],
          spotUvFrontSide: "yes",
          dieCut: "yes", emboss: embossTypes[0]?.name ?? "Brand Name",
          backToBackPesting: "yes",
          otherOperations: ["sorting"],
          changeReason: "Stress test: every process the factory runs",
          reason: "Stress test: every process the factory runs",
        };
        await api.put(`/sales-order-booking/${job.sobId}`, body);
        const after = await api.get(`/sales-order-booking/${job.sobId}`);
        return `side ${after.processSide}; coating ${JSON.stringify(after.frontCoating)}; lamination ${after.frontLamination}; foil ${after.foilsFrontSide}; spot UV ${after.spotUvFrontSide}; emboss ${after.emboss}; back to back ${after.backToBackPesting}; others ${JSON.stringify(after.otherOperations)}`;
      }],
      ["3 ArtWork approved", () => S.approveArtwork(page, api, job)],
      ["4 Job Sheet Preparation", () => S.prepareJobSheet(page, api, job)],
      ["5 Job Card, Production Plan and MR", () => S.makeJobCard(page, api, job)],
      ["6 Review", () => S.reviewMr(page, api, job)],
      ["7 Process Approval", () => S.toolSteps(page, api, job)],
      ["8 Work Order sent", () => S.sendWorkOrder(page, api, job)],
      ["9 Material issued", () => S.issueMaterial(page, api, job)],
    ];
    for (const [i, [name, fn]] of steps.entries()) {
      if (i < job.done) continue;
      await stage(page, job, name, fn, testInfo);
      job.done = i + 1;
      keep();
    }
  });

  test("every step on the floor, attacked then worked", async () => {
    test.setTimeout(30 * 60_000);
    const wo = await api.get(`/production-jobs/${job.cardId}`);
    const ops = wo.operations.filter((o) => o.status !== "cancelled" && (o.kind ?? "step") === "step").sort((a, b) => a.seq - b.seq);
    job.steps = ops.map((o) => `${o.seq} ${o.label ?? o.operation}`);
    say(job, `${job.cardNo}: ${ops.length} steps — ${job.steps.join(" → ")}`);
    note(`the job has many steps (${ops.length})`, ops.length >= 10, job.steps.join(", "));
    const form = await api.get("/downtime-entries/form");
    const reason = (form.reasons ?? [])[0];

    // Attacks before anything ran: a later step can't take or start
    if (ops.length > 1) {
      const second = ops[1];
      await refused(`${second.number} (step 2) takes before step 1 gave anything`, () => api.post(`/operation-cards/${idOf(second)}/entries`, { good: 1, waste: [], final: false }), /at most 0|complete the operation|gave nothing|can take at most/i);
      await refused(`${second.number} finished before step 1`, () => api.post(`/operation-cards/${idOf(second)}/entries`, { good: 0, waste: [], final: true }), /./);
    }

    for (const [i, op] of ops.entries()) {
      const id = idOf(op);
      let card = await api.get(`/operation-cards/${id}`);
      const label = `${card.number} ${card.label}`;
      // A run picked up again: a step done already is only checked at the end
      if (card.status === "completed") { say(job, `— step ${card.seq}: ${label} done already —`); continue; }
      // A kept tool it still needs (a Spot UV film): chosen on the card, as the floor would once the plan is locked
      for (const c of (card.toolChoices ?? []).filter((x) => !x.chosen)) {
        if (!c.options.length) { note(`${label}: ${c.label} in the Tool master`, false, "none to choose"); continue; }
        await accepted(`${label}: ${c.label} chosen on the card`, () => api.post(`/operation-cards/${id}/tool`, { toolId: idOf(c.options[0]) }));
        card = await api.get(`/operation-cards/${id}`);
      }
      say(job, `— step ${card.seq}: ${label} (${card.machineName ?? "no machine"}${card.outside ? ", outside" : ""}) —`);
      // The final flow (owner 2026-12-14): what the step before sent on its WIP Transfers is received here first
      for (const m of (await api.get(`/wip-transfers/opc/${id}`)).filter((x) => x.status === "in_transit" && idOf(x.to) === idOf(card))) {
        await accepted(`${label}: ${m.number} received (${m.quantity} ${m.unit})`, () => api.post(`/wip-transfers/${idOf(m)}/receive`, {}));
      }
      card = await api.get(`/operation-cards/${id}`);
      const t0 = card.totals;
      // The chain: what it may take is what the step before gave (its share)
      if (i > 0) {
        const prev = await api.get(`/operation-cards/${idOf(ops[i - 1])}`);
        note(`${label}: may take what the step before gave`, t0.available > 0, `${prev.number} gave ${prev.totals.given}, this may take ${t0.available} ${card.unitIn}`);
      }
      await refused(`${label}: an entry for more than it may take (${t0.available + 1})`, () => api.post(`/operation-cards/${id}/entries`, { good: t0.available + 1, waste: [], final: false }), /at most|can take/i);
      await refused(`${label}: a negative good`, () => api.post(`/operation-cards/${id}/entries`, { good: -5, waste: [], final: false }), /./);

      const outside = card.outside || (card.machineName && /outside|job ?work/i.test(card.machineName)) || ["lamination", "foil"].includes(card.operation);
      if (outside) {
        // Outward: its order, submitted; the material sent on its challan; Complete when it comes back
        const f = await api.get(`/subcontracting-order/outward-form/${id}`);
        await refused(`${label}: an Outward order with no job worker`, () => api.post(`/subcontracting-order/outward/${id}`, { supplierId: "", qty: f.qty }), /job worker|supplier/i);
        const order = await accepted(`${label}: Outward order made (draft)`, () => api.post(`/subcontracting-order/outward/${id}`, { supplierId: idOf(f.supplierId) ?? f.supplierId, qty: f.qty, rate: 1.5, scheduleDate: f.scheduleDate, note: "stress test" }));
        if (!order) continue;
        await accepted(`${label}: order submitted`, () => api.post(`/subcontracting-order/${idOf(order)}/submit`, {}));
        const challan = await accepted(`${label}: material transferred (challan)`, () => api.post(`/subcontracting-order/${idOf(order)}/transfer`, {}));
        if (challan) await accepted(`${label}: challan submitted (sent to the job worker)`, () => api.post(`/job-work/${idOf(challan)}/submit`, {}));
        card = await api.get(`/operation-cards/${id}`);
        const sent = Number(f.qty);
        await refused(`${label}: Complete for more than was sent (${sent + 10})`, () => api.post(`/job-work/opc/${id}/complete`, { good: sent + 10, waste: 0, final: true }), /more|at the job worker|sent/i);
        const waste = Math.min(Math.max(1, Math.round(sent * 0.01)), Math.max(1, Number(card.allowance ?? 1)));
        await accepted(`${label}: Complete (Outward) ${sent - waste} good, ${waste} waste`, () => api.post(`/job-work/opc/${id}/complete`, { good: sent - waste, waste, final: true }));
      } else {
        if (card.askRunAt || !card.runAt) await accepted(`${label}: In house`, () => api.post(`/operation-cards/${id}/in-house`, {}));
        // Its machine down (a breakdown not stopped): Start refused, then the downtime stopped as the supervisor would
        if (card.machineDown) {
          await refused(`${label}: Start while ${card.machineName} is down (${card.machineDown.number})`, () => api.post(`/operation-cards/${id}/start`, {}), /down/i);
          await accepted(`${label}: ${card.machineDown.number} stopped`, () => api.post(`/downtime-entries/${idOf(card.machineDown)}/end`, {}));
          card = await api.get(`/operation-cards/${id}`);
        }
        const people = (await api.get(`/operation-cards/${id}/entry-form`)).people ?? [];
        const operator = idOf(people.find((p) => (p.machineIds ?? []).includes(card.machineId)) ?? people[0]);
        if (people.length) await refused(`${label}: Start with no operator`, () => api.post(`/operation-cards/${id}/start`, {}), /operator|who runs/i);
        await accepted(`${label}: Start`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator }));
        await refused(`${label}: Start twice`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator }), /running already|runs/i);
        if ((await api.get(`/operation-cards/${id}`)).time?.timer?.running) {
          let slipped = false;
          await refused(`${label}: a desk entry while it runs`, async () => { await api.post(`/operation-cards/${id}/entries`, { good: 1, waste: [], final: false }); slipped = true; }, /running|pause or complete/i);
          if (slipped) await api.post(`/operation-cards/${id}/reverse`, { reason: "stress test: an attack that slipped through, taken back" }).catch(() => null);
        }
        // Only when it really runs; one that slipped through is stopped at once (never left on the machine)
        if (reason && card.machineId && (await api.get(`/operation-cards/${id}`)).time?.timer?.running) {
          let made = null;
          await refused(`${label}: a downtime while it runs`, async () => { made = await api.post("/downtime-entries", { machineId: card.machineId, reasonId: idOf(reason), opcId: id, operatorId: operator, from: nowLocal() }); }, /complete|running|runs/i);
          if (made) await api.post(`/downtime-entries/${idOf(made)}/end`, {}).catch(() => null);
        }
        await refused(`${label}: Pause with a breakdown reason`, () => api.post(`/operation-cards/${id}/pause`, { reasonId: idOf(reason) }), /breakdown|not a pause/i);
        await accepted(`${label}: Pause`, () => api.post(`/operation-cards/${id}/pause`, {}));
        await accepted(`${label}: Resume`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator }));
        card = await api.get(`/operation-cards/${id}`);
        const avail = card.totals.available;
        await refused(`${label}: Complete for more than it may take`, () => api.post(`/operation-cards/${id}/complete`, { good: avail + 1, waste: [], final: false }), /at most|can take/i);
        // A part (half), reversed, done again
        const half = Math.floor(avail / 2);
        await accepted(`${label}: Complete partly (${half})`, () => api.post(`/operation-cards/${id}/complete`, { good: half, waste: [], final: false }));
        await accepted(`${label}: its entry reversed`, () => api.post(`/operation-cards/${id}/reverse`, { reason: "stress test: wrong count, entered again" }));
        card = await api.get(`/operation-cards/${id}`);
        note(`${label}: after the reverse it may take all again`, q3(card.totals.available) === q3(avail), `${card.totals.available} (was ${avail})`);
        await accepted(`${label}: Complete partly again (${half})`, () => api.post(`/operation-cards/${id}/complete`, { good: half, waste: [], final: false }));
        // A downtime between its runs (not running now), then Start refused while down, the downtime stopped
        if (reason && card.machineId && i === 0) {
          // Another job's card paused on the press (the dev app's demo data) rightly refuses a downtime: said, not attacked
          let down = null;
          try {
            down = await api.post("/downtime-entries", { machineId: card.machineId, reasonId: idOf(reason), operatorId: operator, from: nowLocal() });
            note(`${label}: downtime started on ${card.machineName}`, true);
          } catch (e) {
            const msg = String(e.message).replace(/^[A-Z]+ \S+ → \d+: /, "");
            const otherPaused = /is paused on .*complete it first/i.test(msg);
            note(`${label}: downtime on ${card.machineName}${otherPaused ? " refused: another job's card is paused on it (Start-while-down check skipped)" : ""}`, otherPaused, msg.slice(0, 200));
          }
          if (down) await refused(`${label}: Start while the machine is down`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator }), /down/i);
          if (down) await accepted(`${label}: downtime stopped`, () => api.post(`/downtime-entries/${idOf(down)}/end`, {}));
        }
        // The rest: started, completed fully with its waste. The first step wastes over its allowance (a machine fault)
        await accepted(`${label}: Start the rest`, () => api.post(`/operation-cards/${id}/start`, { operatorId: operator }));
        card = await api.get(`/operation-cards/${id}`);
        const rest = card.totals.available;
        const allowLeft = Math.max(0, Number(card.allowance) - card.totals.waste - card.totals.notAccounted);
        const waste = i === 0 ? allowLeft + 25 : Math.min(Math.max(1, Math.round(rest * 0.01)), allowLeft || 1);
        const good = Math.max(0, Math.floor(rest - waste));
        // Its own floor stock (owner 2026-12-13): the full Complete says how much of each it used; left out, it is refused
        const floorForm = await api.get(`/operation-cards/${id}/entry-form`);
        const own = (floorForm.floorStock ?? []).filter((l) => l.own && Number(l.stillToUse) > 0);
        const materials = own.map((l) => ({ mrLineId: l._id ?? l.mrLineId, quantity: Math.min(Number(l.share ?? l.stillToUse), Number(l.onFloor ?? l.share)) }));
        if (own.length && floorForm.floorUseAsked) {
          await refused(`${label}: Complete fully without saying the ${own.map((l) => l.itemName).join(", ")} used`, () => api.post(`/operation-cards/${id}/complete`, { good, waste: [], final: true }), /say how much of/i);
        }
        if (i === 0) {
          // More paper asked while it still runs (a machine fault spoiled sheets): a draft MR
          const raw = await api.get(`/operation-cards/${id}/raw-material`);
          const paper = raw.items.find((x) => x.kind === "paper");
          const mr = await accepted(`${label}: Ask more material (60 sheets, machine fault)`, () => api.post(`/operation-cards/${id}/ask-material`, { itemId: paper.itemId, quantity: 60, why: "Machine fault: stress test" }));
          note(`${label}: the extra MR is a draft`, mr?.mr?.status === "draft", mr?.mr?.number);
          await refused(`${label}: Ask more material with no reason`, () => api.post(`/operation-cards/${id}/ask-material`, { itemId: paper.itemId, quantity: 5, why: "" }), /why/i);
          await accepted(`${label}: Complete fully, waste over the allowance (machine fault)`, () => api.post(`/operation-cards/${id}/complete`, { good, waste: [{ phase: "running", quantity: Math.round(rest - good) }], final: true, overWasteReasonCode: "machine_fault", materials }));
          await refused(`${label}: Ask more material once it is complete`, () => api.post(`/operation-cards/${id}/ask-material`, { itemId: paper.itemId, quantity: 5, why: "late" }), /complete/i);
        } else {
          await accepted(`${label}: Complete fully (${good} good, ${Math.round(rest - good)} waste)`, () => api.post(`/operation-cards/${id}/complete`, { good, waste: rest - good > 0 ? [{ phase: "running", quantity: Math.round(rest - good) }] : [], final: true, materials }));
        }
      }
      // Its in-process check, when the Process Master asks one
      card = await api.get(`/operation-cards/${id}`);
      if (card.check?.required && card.check.state !== "accepted") {
        const qc = await api.get(`/process-quality-checks/opc/${id}/form`);
        // The QC template marked Pass on each parameter (counts only), else read as before
        const pass = (qc.checks ?? []).map((c) => (qc.marks ? { parameter: c.parameter, result: "pass", note: null }
          : { parameter: c.parameter, readings: c.numeric ? [String(c.min ?? c.max ?? 1)] : undefined, value: c.expected ?? null, manual: !!c.manual, result: c.manual ? "pass" : undefined, note: null }));
        // The final flow: each IPQC Request decided whole (all of it accepted here); before it, one check of the card
        const requests = qc.flow && qc.requests?.length ? qc.requests : [null];
        for (const r of requests) {
          await accepted(`${label}: in-process check accepted${r ? ` (${r.number}, ${r.quantity} ${r.unit})` : ""}`, () => api.post(`/process-quality-checks/opc/${id}`, {
            inspectionDate: qc.today, sampleSize: 1, note: "", checks: pass, ...(r ? { requestId: idOf(r), accepted: r.quantity, rejected: 0, rework: 0, onHold: 0 } : {}),
          }));
        }
      }
      // The final flow: its accepted output sent on to the next step on a WIP Transfer (the next step receives it)
      if (i < ops.length - 1) {
        const tf = await api.get(`/wip-transfers/opc/${id}/form`);
        if (Number(tf.available) > 0) await accepted(`${label}: WIP Transfer of ${tf.available} to the next step`, () => api.post(`/wip-transfers/opc/${id}`, {}));
        else if (tf.why) note(`${label}: nothing to transfer`, true, tf.why);
      }
      card = await api.get(`/operation-cards/${id}`);
      note(`${label}: completed`, card.status === "completed", `status ${card.status}; took ${card.totals.taken}, good ${card.totals.good}, waste ${card.totals.waste + card.totals.notAccounted}`);
      if (card.status === "completed") await refused(`${label}: an entry after it is complete`, () => api.post(`/operation-cards/${id}/entries`, { good: 1, waste: [], final: false }), /./);
    }
    keep();
  });

  test("received, inspected, leftovers back; then the tracking", async ({ page }, testInfo) => {
    test.setTimeout(20 * 60_000);
    for (const [name, fn] of [["11 Production Receipt", S.receivePieces], ["12 FG Quality Check", S.inspectPieces], ["13 Leftovers returned", S.returnLeftovers]]) {
      await stage(page, job, name, () => fn(page, api, job), testInfo).catch((e) => note(`${name}`, false, String(e.message).slice(0, 300)));
    }

    // ---------------------------------------------------------------- the tracking
    const wo = await api.get(`/production-jobs/${job.cardId}`);
    const ops = wo.operations.filter((o) => o.status !== "cancelled" && (o.kind ?? "step") === "step").sort((a, b) => a.seq - b.seq);
    const cards = [];
    for (const o of ops) cards.push(await api.get(`/operation-cards/${idOf(o)}`));
    const raw = await api.get(`/operation-cards/${idOf(ops[0])}/raw-material`);
    // The chain: each step took what the step before it gave (scaled from sheets to pieces where it is cut)
    for (const [i, c] of cards.entries()) {
      if (!i) continue;
      const src = c.source ? cards.find((x) => idOf(x) === idOf(c.source) || x.number === c.source.number) : cards[i - 1];
      if (!src) continue;
      const share = Number(src.plannedOut) > 0 ? Number(c.plannedIn) / Number(src.plannedOut) : 1;
      const gave = q3(src.totals.given * share);
      note(`chain: ${c.number} ${c.label} took what ${src.number} ${src.label} gave`, Math.abs(c.totals.taken - gave) <= 1, `took ${c.totals.taken}, gave ${gave}`);
    }
    // The raw material account: issued = used + with the job + returned
    for (const it of raw.items) note(`material account: ${it.itemName}`, Math.abs(it.issued - (it.used + it.withJob + it.returned)) <= 0.01, `issued ${it.issued} = used ${it.used} + with job ${it.withJob} + returned ${it.returned}`);
    // Nothing running, nothing left to close
    const open = cards.filter((c) => c.time?.timer?.running);
    note("no timer left running", open.length === 0, open.map((c) => c.number).join(", "));
    note("every step completed", cards.every((c) => c.status === "completed"), cards.filter((c) => c.status !== "completed").map((c) => `${c.number} ${c.status}`).join(", "));
    note(`the job is done (${wo.status})`, ["completed", "closed"].includes(wo.status), wo.status);

    const rows = cards.map((c) => `| ${c.seq} | ${c.label} | ${c.outside ? "Outward" : c.machineName ?? ""} | ${c.plannedIn} ${c.unitIn} | ${c.totals.taken} | ${c.totals.good} | ${q3(c.totals.waste + c.totals.notAccounted)} (${c.allowance}) | ${c.time?.minutes ?? 0} | ${c.rows.filter((r) => !r.reversed).length} (${c.rows.filter((r) => r.reversed).length} reversed) | ${c.status} |`);
    const report = [
      `# Stress run ${TAG}: ${job.cardNo} (${job.product.name}, ${job.quantity} pieces)`, "",
      `Job ${wo.status}; ${cards.length} steps; ${checks.filter((c) => c.ok).length} of ${checks.length} checks as expected.`, "",
      "## Steps", "", "| # | Step | Where | Planned in | Took | Good | Waste (allowed) | Minutes | Entries | Status |", "|---|---|---|---|---|---|---|---|---|---|", ...rows, "",
      "## Raw material", "", "| Material | Planned | Extra asked | Issued | Used | With the job | Returned |", "|---|---|---|---|---|---|---|",
      ...raw.items.map((it) => `| ${it.itemName} | ${it.planned} ${it.uom} | ${it.extra} | ${it.issued} | ${it.used} | ${it.withJob} | ${it.returned} |`), "",
      "## Checks", "", ...checks.map((c) => `- ${c.ok ? "✓" : "✗ **FAILED**"} ${c.what}${c.detail ? ` — ${c.detail}` : ""}`),
    ].join("\n");
    if (process.env.STRESS_REPORT) writeFileSync(process.env.STRESS_REPORT, report);
    console.log(report);
    expect(checks.filter((c) => !c.ok).map((c) => `${c.what}: ${c.detail}`)).toEqual([]);
  });
});
