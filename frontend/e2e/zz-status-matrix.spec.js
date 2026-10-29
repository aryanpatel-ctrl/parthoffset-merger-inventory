/**
 * Status matrix (check, 2026-10-26): MRs in every review situation, and what each screen says about them: the MR
 * list (which filter holds it, its pill), the MR page (pill, current step), the Review list (which tab, its pill)
 * and the Review page (pill, current step). Writes the matrix to PW_OUT/status-matrix.json for review.
 */
import fs from "fs";
import path from "path";
import { test, pillOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const idOf = (d) => d.data?._id || d._id;
const other = (itemName, quantity = 10) => ({ itemType: "other", itemName, quantity, unit: "Nos" });

test("status matrix: every MR / Review situation on the four screens", async ({ page, api, apiAs, pageAs, seed }) => {
  test.setTimeout(1_500_000);
  const approver = await apiAs(seed.approver.token);
  const make = async (tag, names) => {
    const mr = await api.post("/inventory/material-requisition", {
      origin: "advance_purchase", purpose: { category: "safety_stock", text: "status matrix" }, requestingDepartment: "production",
      requiredDate: day(10), items: names.map((n) => other(`${tag} ${n}`)),
    });
    return { id: idOf(mr), no: mr.data?.requisitionNo || mr.requisitionNo };
  };
  const lines = async (id) => (await api.get(`/inventory/material-requisition/${id}`)).items;
  const decide = async (id, decisions) => {
    const ls = await lines(id);
    await approver.post(`/inventory/material-requisition/${id}/review-lines`, { lines: ls.map((l, i) => ({ lineId: l._id, ...decisions[i] })) });
  };
  const A = { decision: "approved" };
  const H = { decision: "hold" };
  const R = { decision: "rejected", reason: "not needed now" };

  const cases = {};
  cases["1 Draft"] = await make("SM1", ["a"]);
  cases["2 Waiting approval"] = await make("SM2", ["a"]);
  await api.post(`/inventory/material-requisition/${cases["2 Waiting approval"].id}/submit`);
  const submitted = async (key, tag, names) => { cases[key] = await make(tag, names); await api.post(`/inventory/material-requisition/${cases[key].id}/submit`); return cases[key].id; };
  await decide(await submitted("3 All on hold", "SM3", ["a", "b"]), [H, H]);
  await decide(await submitted("4 One approved, one on hold", "SM4", ["a", "b"]), [A, H]);
  await decide(await submitted("5 Approved, not sent", "SM5", ["a"]), [A]);
  const s6 = await submitted("6 Approved and sent", "SM6", ["a"]);
  await decide(s6, [A]);
  await approver.post(`/inventory/material-requisition/${s6}/send-for-rfq`);
  await decide(await submitted("7 All rejected", "SM7", ["a", "b"]), [R, R]);
  await decide(await submitted("8 One approved, one rejected (open)", "SM8", ["a", "b"]), [A, R]);
  const s9 = await submitted("9 Rejection accepted", "SM9", ["a", "b"]);
  await decide(s9, [A, R]);
  await api.post(`/inventory/material-requisition/${s9}/rejected-lines`, { lines: [{ lineId: (await lines(s9))[1]._id, action: "accept" }] });
  const s10 = await submitted("10 Rejected line resubmitted", "SM10", ["a", "b"]);
  await decide(s10, [A, R]);
  await api.post(`/inventory/material-requisition/${s10}/rejected-lines`, { lines: [{ lineId: (await lines(s10))[1]._id, action: "resubmit", quantity: 5 }] });
  const s11 = await submitted("11 Sent back by buyer", "SM11", ["a"]);
  await decide(s11, [A]);
  await approver.post(`/inventory/material-requisition/${s11}/send-for-rfq`);
  await api.post(`/inventory/material-requisition/${s11}/send-back`, { lineIds: [(await lines(s11))[0]._id], reason: "price went up, confirm qty" });
  const s12 = await submitted("12 Closed", "SM12", ["a"]);
  await decide(s12, [A]);
  await api.post(`/inventory/material-requisition/${s12}/close`, { reason: "no longer needed" });
  const s13 = await submitted("13 Cancelled after approval", "SM13", ["a"]);
  await decide(s13, [A]);
  await api.post(`/inventory/material-requisition/${s13}/cancel`, { reason: "job dropped" });
  console.log("cases 1-13 made");
  cases["14 Cancelled draft"] = await make("SM14", ["a"]);
  await api.post(`/inventory/material-requisition/${cases["14 Cancelled draft"].id}/cancel`, {});

  // Where each MR shows: list filters / Review tabs (collect row numbers per view), pills from the "all" view
  const numbersOn = async (url) => {
    await page.goto(url);
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500);
    console.log(`list ${url}`);
    return page.locator("tbody tr").allInnerTexts();
  };
  const mrViews = ["draft", "submitted", "rejected", "closed", "cancelled"];
  const reviewTabs = ["pending", "in_process", "approved", "rejected"];
  const mrIn = {}; const reviewIn = {};
  for (const v of mrViews) mrIn[v] = (await numbersOn(`/admin/inventory/material-requisition?view=${v}&limit=100`)).join("\n");
  for (const t of reviewTabs) reviewIn[t] = (await numbersOn(`/admin/inventory/review?tab=${t}&limit=100`)).join("\n");
  const allMrRows = await numbersOn("/admin/inventory/material-requisition?view=all&limit=100");
  const allReviewRows = await numbersOn("/admin/inventory/review?tab=all&limit=100");
  const rowOf = (rows, no) => (rows.find((r) => r.includes(no)) || "").replace(/\s+/g, " ");

  const reviewer = await pageAs(seed.approver.token);
  const matrix = [];
  for (const [label, { id, no }] of Object.entries(cases)) {
    console.log(`case ${label}`);
    const doc = await api.get(`/inventory/material-requisition/${id}`);
    await page.goto(`/admin/inventory/material-requisition/${id}`);
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    const mrPill = await pillOf(page).innerText({ timeout: 5000 }).catch(() => "-");
    const mrStep = await page.locator("button[aria-current='step']").first().getAttribute("aria-label", { timeout: 3000 }).catch(() => null)
      || await page.locator("button[aria-current='step']").first().innerText({ timeout: 3000 }).catch(() => "all done");
    await reviewer.goto(`/admin/inventory/review/${id}`);
    await reviewer.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    const rvPill = await pillOf(reviewer).innerText({ timeout: 5000 }).catch(() => "-");
    const rvStep = await reviewer.locator("button[aria-current='step']").first().innerText({ timeout: 3000 }).catch(() => "all done");
    matrix.push({
      case: label,
      no,
      server: { mrStatus: doc.mrStatus, approved: !!doc.approvedAt, rejectedOpen: doc.rejectedOpen, awaitingRfqSend: doc.awaitingRfqSend, linesInReview: doc.linesInReview, decisions: doc.items.map((l) => l.review?.decision || "-").join(",") },
      mrListFilters: mrViews.filter((v) => mrIn[v].includes(no)),
      mrListRow: rowOf(allMrRows, no).slice(0, 160),
      mrPage: { pill: mrPill.trim(), step: String(mrStep).replace(/\s+/g, " ").trim() },
      reviewTabs: reviewTabs.filter((t) => reviewIn[t].includes(no)),
      reviewListRow: rowOf(allReviewRows, no).slice(0, 160),
      reviewPage: { pill: rvPill.trim(), step: String(rvStep).replace(/\s+/g, " ").trim() },
    });
  }
  const out = path.join(process.env.PW_OUT || "test-results", "status-matrix.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(matrix, null, 2));
  console.log(`MATRIX ${out}`);
});
