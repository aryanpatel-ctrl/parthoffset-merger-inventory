/**
 * Support for the live run (twenty-jobs.spec.js): the settings from the environment, the API as the signed-in user
 * (only to read ids and numbers, and for the few steps no screen does), a signed-in page, the screens' own pickers
 * (the menu-style selects of the old forms), a log line per stage and a screenshot when a stage fails.
 */
/* global process, Buffer */
import { request, expect } from "@playwright/test";

export const LIVE = {
  api: (process.env.LIVE_API || "http://localhost:4604/compat/admin").replace(/\/$/, ""),
  web: (process.env.LIVE_WEB || "http://localhost:3604").replace(/\/$/, ""),
  user: process.env.LIVE_USER || "aryan.patel",
  password: process.env.LIVE_PASSWORD || "",
  count: Number(process.env.LIVE_COUNT || 20),
};

export const day = (n = 0) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export const ddmmyyyy = (n = 0) => { const [y, m, d] = day(n).split("-"); return `${d}/${m}/${y}`; };
export const idOf = (d) => String(d?.data?._id || d?._id || d?.id || d);
export const rowsOf = (x) => (Array.isArray(x) ? x : x?.data || x?.rows || x?.docs || []);
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Signs in once (POST /auth/login) and gives the token and an API client: data back, or an Error with the server's words */
export const signIn = async () => {
  // A token given (LIVE_TOKEN: minted for the owner's dev app) is used as it is
  if (process.env.LIVE_TOKEN) return process.env.LIVE_TOKEN;
  if (!LIVE.password) throw new Error("LIVE_PASSWORD is not set: the live run signs in as LIVE_USER with it");
  const ctx = await request.newContext();
  const r = await ctx.post(`${LIVE.api}/auth/login`, { data: { userName: LIVE.user, password: LIVE.password } });
  const body = await r.json().catch(() => ({}));
  await ctx.dispose();
  const token = body.accessToken || body.data?.accessToken;
  if (!token) throw new Error(`Sign-in of ${LIVE.user} refused: ${r.status()} ${body.message || ""}`);
  return token;
};

export const apiClient = async (token) => {
  const ctx = await request.newContext({ extraHTTPHeaders: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const call = async (method, path, data, params) => {
    const r = await ctx.fetch(`${LIVE.api}${path}`, { method, ...(data !== undefined ? { data } : {}), ...(params ? { params } : {}) });
    let body = null;
    try { body = await r.json(); } catch { body = null; }
    if (r.status() >= 400 || body?.status === false) throw new Error(`${method} ${path} → ${r.status()}: ${body?.message || ""}${body?.errors ? ` ${JSON.stringify(body.errors)}` : ""}`);
    return body?.data;
  };
  return {
    get: (path, params) => call("GET", path, undefined, params),
    post: (path, data = {}) => call("POST", path, data),
    put: (path, data = {}) => call("PUT", path, data),
    patch: (path, data = {}) => call("PATCH", path, data),
    dispose: () => ctx.dispose(),
  };
};

/** One line per stage, so the person watching the window can follow the run in the terminal */
export const say = (job, text) => console.log(`[${new Date().toLocaleTimeString("en-GB")}] ${job ? `Job ${job.n} ` : ""}${text}`);

/**
 * Runs one stage of a job: logs it, and on a failure keeps a screenshot named after the job and stage and fails with
 * the stage's name, the error and any toast the screen showed
 */
export const stage = async (page, job, name, work, testInfo) => {
  say(job, `▶ ${name}`);
  const started = Date.now();
  try {
    const out = await work();
    say(job, `✓ ${name} (${Math.round((Date.now() - started) / 1000)} s)${out ? `: ${out}` : ""}`);
    return out;
  } catch (e) {
    const toasts = await toastTexts(page);
    const file = testInfo.outputPath(`job-${job?.n ?? 0}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`);
    await page.screenshot({ path: file, fullPage: true }).catch(() => {});
    await testInfo.attach(`job ${job?.n ?? 0}: ${name}`, { path: file, contentType: "image/png" }).catch(() => {});
    const msg = `Job ${job?.n ?? "-"} failed at "${name}" on ${page.url()}: ${String(e?.message || e).split("\n")[0]}${toasts.length ? ` | screen said: ${toasts.join(" / ")}` : ""}`;
    say(job, `✗ ${msg}`);
    throw new Error(msg, { cause: e });
  }
};

/** The toasts on the screen now (Chakra alerts) */
export const toastTexts = async (page) => page.locator(".chakra-alert, [role='status']").evaluateAll((els) => els.map((e) => e.textContent.trim()).filter(Boolean)).catch(() => []);

/** A menu-style select of the old forms (CustomSelect / the search select): its button, then the option */
export const pickMenu = async (page, scope, buttonName, option, { search } = {}) => {
  const button = typeof buttonName === "string" ? scope.getByRole("button", { name: buttonName, exact: true }).first() : buttonName;
  await button.click();
  const menu = page.locator("[role='menu']:visible").last();
  if (search) {
    const box = menu.getByPlaceholder(/Search/i).first();
    await box.waitFor({ state: "visible" });
    await box.fill(search);
  }
  const item = menu.getByRole("menuitem", { name: option }).first();
  await item.waitFor({ state: "visible", timeout: 20_000 });
  await item.click();
};

/** A small PNG (a 2×2 pixel image) for any step that needs an image file */
export const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==", "base64");

/** An imposed front side as a PDF: the four process colours, a quarter of the sheet each (what the ink reading measures) */
export const cmykPdf = () => {
  const code = "1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f";
  return Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<<>>>>endobj
4 0 obj<</Length ${code.length}>>stream
${code}
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF
`);
};

/** A list row's View / Edit: its own button, or inside its Actions ⋮ (the ListingLayout look) */
export const rowAction = async (page, row, name) => {
  const direct = row.getByRole("button", { name, exact: true });
  if (await direct.count()) { await direct.first().click(); return; }
  await row.getByRole("button", { name: "Actions", exact: true }).click();
  const pop = page.locator(".chakra-popover__content:visible").last();
  await pop.getByRole("button", { name, exact: true }).or(pop.getByRole("menuitem", { name, exact: true })).first().click();
};

/** The one reason dialog (shared/doc ReasonDialog): its reason typed, then its confirm button */
export const answerReason = async (page, reason, confirm) => {
  const dialog = page.getByRole("alertdialog").last();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox").first().fill(reason);
  await dialog.getByRole("button", { name: confirm, exact: true }).click();
  await expect(dialog).toBeHidden();
};

/** A list's search box (when it has one) and the row that names `text` */
export const listRow = async (page, text) => {
  const box = page.getByRole("textbox", { name: "Search" }).or(page.getByPlaceholder(/^Search/)).first();
  if (await box.waitFor({ timeout: 15_000 }).then(() => true, () => false)) await box.fill(text);
  const row = page.locator("tbody tr").filter({ hasText: text }).first();
  await expect(row).toBeVisible();
  return row;
};
