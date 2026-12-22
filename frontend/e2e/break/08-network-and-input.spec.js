/**
 * Break tests: a slow or dropped connection in the middle of an action, a session that expired while the page sat
 * open, and form boxes that quietly change what was typed (capital letter forced on codes, a minus sign dropped).
 */
import { test, expect, pillOf, day, idOf, rowsOf, headBtn, toastTexts, sentPo, ddmmyyyy } from "../journey/support";
import { pickBin } from "../fixtures";
import { draftMr, pendingQcGrn, supplierOf, approvedMr, draftRfq } from "./helpers";

test.use({ actionTimeout: 15_000 });

/** Holds every matching request for `ms` before letting it through (a slow mobile connection) */
const slow = async (page, re, ms = 3000) => page.route(re, async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.continue(); });

test("slow network: Record at gate clicked again 0.7 s later (the first still loading) → one gate entry", async ({ team, admin }) => {
  const supplier = await supplierOf(admin, "Slow Gate Co");
  const { poId, poNumber } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Slow gate board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto("/admin/inventory/gate-entry/create");
  await store.getByRole("combobox", { name: "Purchase Order" }).selectOption({ label: `${poNumber} · Slow Gate Co` });
  await store.getByRole("textbox", { name: "Vehicle no." }).fill("GJ01SL0001");
  await store.getByRole("row", { name: /Slow gate board/ }).getByRole("spinbutton").fill("20");
  await slow(store, /\/admin\/inventory\/gate-entries$/);
  const btn = store.getByRole("button", { name: "Record at gate" });
  await btn.click();
  await store.waitForTimeout(700);
  if (await btn.isVisible() && await btn.isEnabled()) await btn.click();
  await expect(store).toHaveURL(/\/inventory\/gate-entry$/, { timeout: 15_000 });
  await store.waitForTimeout(3500);
  const gates = rowsOf(await sanjay.get("/inventory/gate-entries", { limit: 50 })).filter((g) => String(g.purchaseOrder?._id || g.purchaseOrder) === poId);
  expect(gates).toHaveLength(1);
});

test("slow network: Confirm Issue clicked again 0.7 s later → one issue", async ({ page, admin, apiAs, seed }) => {
  await seed.seedStock({ itemName: "Slow issue kraft", quantity: 100, rate: 10, unit: "Kg", batchNumber: "SI1" });
  const jc = await seed.seedJobCard();
  const mrId = idOf(await admin.post("/inventory/material-requisition", { origin: "job_card", jobCard: jc.id, mrType: "supplementary", supplementaryReason: { category: "wastage", text: "extra for the e2e run" }, requestingDepartment: "production", requiredDate: day(10), items: [{ itemType: "other", itemName: "Slow issue kraft", quantity: 30, unit: "Kg" }] }));
  await admin.post(`/inventory/material-requisition/${mrId}/submit`);
  await (await apiAs(seed.approver.token)).post(`/inventory/material-requisition/${mrId}/approve`, { comment: "approved for slow net" });
  await seed.jobCardStage(jc.id, "submitted"); // Material goes to a job submitted to production (F3)
  await page.goto("/admin/inventory/material-issue/new");
  await page.getByRole("button", { name: "Select Job Card", exact: true }).click();
  await page.getByRole("menuitem", { name: jc.jobCardNo }).click();
  // The job has its Job Material Demand too: the extra request is picked
  await page.getByRole("button", { name: "Select MR" }).click();
  await page.getByRole("menuitem", { name: /^MR-/ }).click();
  await page.getByRole("button", { name: "Select Person" }).click();
  await page.getByRole("menuitem", { name: /E2E Admin/ }).click();
  await page.getByRole("row", { name: /Slow issue kraft/ }).getByRole("spinbutton").fill("10");
  await slow(page, /\/admin\/inventory\/material-issue(\/[0-9a-f]{24}\/issue)?$/);
  const btn = page.getByRole("button", { name: "Confirm Issue" });
  await btn.click();
  await page.waitForTimeout(700);
  if (await btn.isVisible() && await btn.isEnabled()) await btn.click();
  await expect(page).toHaveURL(/\/inventory\/material-issue\/[0-9a-f]{24}$/, { timeout: 20_000 });
  await page.waitForTimeout(4000);
  const all = rowsOf(await admin.get("/inventory/material-issue", { limit: 50 })).filter((i) => String(i.materialRequisition?._id || i.materialRequisition) === mrId && i.issueStatus !== "cancelled");
  expect(all).toHaveLength(1);
});

test("slow network: Post (stock transfer) clicked again 0.7 s later → one transfer", async ({ page, admin, seed }) => {
  await seed.seedStock({ itemName: "Slow move kraft", quantity: 60, rate: 10, unit: "Kg", batchNumber: "SM1" });
  const binB = await seed.seedBin();
  await page.goto("/admin/inventory/stock-transfer/create");
  await page.getByRole("combobox", { name: "Purpose" }).selectOption({ label: "Transfer between bins" });
  await pickBin(page.getByRole("combobox", { name: "From bin" }), seed.bin.name);
  await pickBin(page.getByRole("combobox", { name: "To bin" }), binB.name);
  await page.getByRole("button", { name: "Add a lot" }).click();
  const lot = page.getByRole("row", { name: /Choose a lot/ });
  const label = (await lot.getByRole("option").allTextContents()).find((t) => t.startsWith(`Slow move kraft · ${seed.bin.name} · SM1`));
  await lot.getByRole("combobox").selectOption({ label });
  await page.getByRole("row", { name: /Slow move kraft/ }).getByRole("spinbutton").fill("20");
  await page.getByRole("textbox", { name: "Reason / remarks" }).fill("slow network");
  await slow(page, /\/admin\/inventory\/stock-transfers/);
  const btn = page.getByRole("button", { name: "Post" });
  await btn.click();
  await page.waitForTimeout(700);
  if (await btn.isVisible() && await btn.isEnabled()) await btn.click();
  await expect(page).toHaveURL(/\/inventory\/stock-transfer$/, { timeout: 20_000 });
  await page.waitForTimeout(4000);
  const list = rowsOf(await admin.get("/inventory/stock-transfers", { limit: 20 })).filter((t) => t.transferStatus !== "cancelled");
  expect(list).toHaveLength(1);
});

test("connection drops on Post to stock: a clear message, nothing posted, the button works again and posts once", async ({ team, admin, seed, guard }) => {
  guard.allowConsole(/ERR_INTERNET_DISCONNECTED/);
  const store = await team.api("storekeeper");
  const isha = await team.api("inspector");
  const { grnId } = await pendingQcGrn({ admin, store, binId: seed.bin.id }, "Drop post glue", { ordered: 100, received: 60 });
  await isha.post(`/inventory/grn/${grnId}/complete-qc`, { items: [{ itemIndex: 0, acceptedQty: 60, rejectedQty: 0 }] });
  const m = await team.page("storeManager");
  await m.goto(`/admin/inventory/quality-check/${grnId}`);
  await m.route(/\/grn\/[0-9a-f]{24}\/post$/, (route) => route.abort("internetdisconnected"));
  await headBtn(m, "Post to stock").click();
  await m.waitForTimeout(1500);
  const msgs = await toastTexts(m);
  expect(msgs.join(" "), "the user is told the connection failed").toMatch(/network|connect|internet|offline|server|could not|failed/i);
  expect(await admin.stockRows("Drop post glue")).toEqual([]);
  await m.unroute(/\/grn\/[0-9a-f]{24}\/post$/);
  await expect(headBtn(m, "Post to stock")).toBeEnabled();
  await headBtn(m, "Post to stock").click();
  await expect(pillOf(m)).toHaveText("Posted");
  expect((await admin.stockRows("Drop post glue")).reduce((n, r) => n + r.quantity, 0)).toBe(60);
});

test("session expired while the MR page sat open: Submit refused, the user is sent to sign in (no white screen), nothing changed", async ({ browser, admin, seed }) => {
  const mrId = await draftMr(admin, "Expired glue");
  // Signed in once (not on every page load like the fixtures), so a later sign-out sticks
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript((t) => { if (!window.sessionStorage.getItem("seeded")) { window.localStorage.setItem("admin_accessToken", t); window.sessionStorage.setItem("seeded", "1"); } }, seed.token);
  const page = await ctx.newPage();
  await page.goto(`/admin/inventory/material-requisition/${mrId}`);
  await headBtn(page, "Edit").click();
  // The token is no longer valid (logged out elsewhere / expired)
  await page.evaluate(() => window.localStorage.setItem("admin_accessToken", "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjAwMCJ9.invalid"));
  await headBtn(page, "Submit for approval").click();
  await page.waitForTimeout(2500);
  expect((await admin.get(`/inventory/material-requisition/${mrId}`)).mrStatus).toBe("draft");
  const len = await page.evaluate(() => (document.querySelector("#root")?.innerText || "").trim().length);
  expect(len, "white screen after the session expired").toBeGreaterThan(20);
  const onLogin = /login|sign-?in/i.test(page.url()) || (await page.getByRole("button", { name: /log ?in|sign ?in/i }).count()) > 0;
  const told = (await toastTexts(page)).join(" ");
  expect(onLogin || /session|log ?in|sign ?in|expired|unauthori/i.test(told), `url ${page.url()} toasts ${told}`).toBe(true);
  await ctx.close();
});

test("GRN form: the lot number is kept exactly as typed ('lot-a1' must not become 'Lot-a1')", async ({ team, admin, seed }) => {
  const supplier = await supplierOf(admin, "Case GRN Co");
  const { poId } = await sentPo(admin, { supplier, items: [{ itemType: "other", itemName: "Case grn board", quantity: 20, unit: "Kg", rate: 10 }] });
  const store = await team.page("storekeeper");
  const sanjay = await team.api("storekeeper");
  await store.goto(`/admin/inventory/grn/new?poId=${poId}`);
  const row = store.getByRole("row", { name: /Case grn board/ });
  await row.getByRole("spinbutton").nth(1).fill("20");
  await row.getByRole("textbox", { name: /^Batch/ }).fill("lot-a1");
  await row.getByRole("button", { name: "Select location" }).click();
  await store.getByRole("menuitem", { name: seed.bin.name }).click();
  // The form saves the draft; it is sent to Quality Check from its page (owner 2026-11-16: no Send to QC on the form)
  await store.getByRole("button", { name: "Save Draft" }).click();
  await expect(store).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  await store.getByRole("button", { name: "Send to QC" }).click();
  await expect(store.getByRole("button", { name: "Open Quality Check" })).toBeVisible({ timeout: 15_000 });
  const grn = await sanjay.get(`/inventory/grn/${store.url().split("/").pop()}`);
  expect(grn.items[0].batchNumber).toBe("lot-a1");
});

test("Quote modal: a rate typed as -9.5 is refused, not saved as ₹9.50", async ({ team, admin }) => {
  const ravi = await team.api("requester");
  const asha = await team.api("approver");
  const bharat = await team.api("buyer");
  const A = await supplierOf(admin, "Minus Rate Co");
  const mrId = await approvedMr(ravi, asha, "Minus glue", 10, { send: true });
  const rfqId = await draftRfq(bharat, mrId, "Minus glue", 10, [A]);
  await bharat.post(`/inventory/rfq/${rfqId}/send`, { sendVia: "manual" });
  const p = await team.page("buyer");
  await p.goto(`/admin/inventory/vendor-rfq/${rfqId}`);
  await headBtn(p, "Edit").click();
  await headBtn(p, "Record quote…").click();
  const modal = p.getByRole("dialog", { name: /Record Quote from Minus Rate Co/ });
  await modal.getByRole("textbox", { name: "Valid Until" }).fill(ddmmyyyy(30));
  const rate = modal.getByRole("row", { name: /Minus glue/ }).getByRole("spinbutton").nth(1);
  await rate.fill("-9.5");
  const shown = await rate.inputValue();
  await modal.getByRole("button", { name: "Save Quote" }).click();
  await p.waitForTimeout(1500);
  const rfq = await bharat.get(`/inventory/rfq/${rfqId}`);
  const q = rfq.suppliers[0].quoteId;
  expect(q?.items?.[0]?.rate ?? null, `typed -9.5, the box showed "${shown}"`).toBeNull();
});
