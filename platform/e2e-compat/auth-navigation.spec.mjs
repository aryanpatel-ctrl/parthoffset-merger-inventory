/**
 * Sign-in, sign-out, the session, the first login, the sidebar and the route guards of the current screens, on the
 * current app AND on the platform (its compatibility layer, /compat/admin). The current app's suite has no browser
 * test of these (its specs sign in by storing a token), so they are here, run from frontend/ with the same servers:
 *
 *   PW_TEST_DIR=../platform/e2e-compat PW_API_PORT=4714 npx playwright test                       the current app
 *   PW_TEST_DIR=../platform/e2e-compat PW_TARGET=platform PW_API_PORT=4614 npx playwright test    the platform
 *
 * Users come from the control server (/create-user, the current app's rights), get a temporary password from an
 * administrator (POST /admin/user/:id/reset-password, both backends) and sign in through the form. Every window is
 * watched: an uncaught page error or a 5xx answer fails the test. Routes the platform does not answer yet (later
 * phases: the masters the app shell preloads, the dashboard's figures) answer 404 there; those, and the browser's
 * "Failed to load resource" line for any 4xx, are listed on the test (annotation), not failures.
 */
import { test, expect, API } from "../../frontend/e2e/fixtures.js";

const PLATFORM = process.env.PW_TARGET === "platform";
const CONTROL = `http://localhost:${Number(process.env.PW_API_PORT || 4104) + 1}`;
const FORBIDDEN = "You don't have access to this page";
const NEW_PASSWORD = "Fresh@2026";

const REQUESTER = { name: "Ravi Requester", permissions: ["materialRequisition_read", "materialRequisition_create", "materialRequisition_update", "materialRequisition_delete", "materialRequisition_cancel"] };
const APPROVER = { name: "Asha Approver", permissions: ["materialRequisition_read", "materialRequisition_approve"] };

/** Watches a window: page errors and 5xx fail the test; 4xx answers and console errors of routes not built yet are listed */
const watch = (page, label, log) => {
  page.on("pageerror", (e) => log.pageerror.push(`[${label}] ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const text = m.text();
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text) || (PLATFORM && /Cannot (GET|POST|PUT|PATCH|DELETE) \/compat\/admin\//.test(text))) log.notYet.push(`[${label}] ${text.slice(0, 160)}`);
    // The sign-in page logs every refused login itself (Signin.jsx "[LOGIN DEBUG CLIENT] …"), on both apps
    else if (/^\[LOGIN DEBUG CLIENT\]/.test(text) || log.allowed.some((re) => re.test(text))) log.expected.push(`[${label}] ${text.slice(0, 120)}`);
    else log.console.push(`[${label}] ${text.slice(0, 300)}`);
  });
  page.on("response", (r) => {
    if (!r.url().startsWith(API)) return;
    if (r.status() >= 500) log.server5xx.push(`[${label}] ${r.request().method()} ${r.url().replace(API, "")} → ${r.status()}`);
    else if (r.status() === 404) log.notFound.push(`${r.request().method()} ${r.url().replace(API, "").replace(/\?.*$/, "")}`);
  });
};

const it = test.extend({
  log: [async ({}, use, testInfo) => {
    const log = { pageerror: [], console: [], server5xx: [], notYet: [], notFound: [], expected: [], allowed: [] };
    await use(log);
    const notFound = [...new Set(log.notFound)].sort();
    if (notFound.length) testInfo.annotations.push({ type: "not mapped yet (404)", description: notFound.join(", ") });
    expect.soft(log.pageerror, "no uncaught page error").toEqual([]);
    expect.soft(log.server5xx, "no 5xx answer").toEqual([]);
    // The current app answers every route the shell asks: its console must stay clean of anything else
    expect.soft(log.console, "no console error").toEqual([]);
  }, { auto: true }],
  /** A browser window that is NOT signed in */
  fresh: async ({ browser, log }, use) => {
    const contexts = [];
    await use(async (label = "user") => {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      contexts.push(context);
      const page = await context.newPage();
      watch(page, label, log);
      return page;
    });
    await Promise.all(contexts.map((c) => c.close()));
  },
  /** The backend as the seeded Super Admin, over the current app's /admin paths (the platform's server aliases them) */
  admin: async ({ seed, request }, use) => {
    const headers = { Authorization: `Bearer ${seed.token}` };
    await use({
      get: async (path) => request.get(`${API}/admin${path}`, { headers }),
      post: async (path, data = {}) => request.post(`${API}/admin${path}`, { headers, data }),
    });
  },
  /** A user with only the given rights and a temporary password set by the administrator: { id, name, userName, temporary } */
  person: async ({ seed, request, admin }, use) => {
    await use(async (job) => {
      const made = await (await seed.control.post(`${CONTROL}/create-user`, { data: job })).json();
      const me = await (await request.get(`${API}/admin/auth/currentUser`, { headers: { Authorization: `Bearer ${made.token}` } })).json();
      const reset = await (await admin.post(`/user/${made.id}/reset-password`)).json();
      expect(reset.status, JSON.stringify(reset)).toBe(true);
      return { id: made.id, name: made.name, userName: me.data.userName, temporary: reset.data.newPassword };
    });
  },
  /**
   * The same user with a password of their own (the first-login change made through the API), in a request context
   * of its own: the current app also answers a login with cookies, and reads its cookie before the Authorization
   * header, so the shared context would act as this user afterwards
   */
  member: async ({ person, playwright }, use) => {
    await use(async (job, password = NEW_PASSWORD) => {
      const p = await person(job);
      const own = await playwright.request.newContext();
      try {
        const login = await (await own.post(`${API}/admin/auth/login`, { data: { userName: p.userName, password: p.temporary } })).json();
        expect(login.requirePasswordChange, JSON.stringify(login)).toBe(true);
        const changed = await (await own.post(`${API}/admin/auth/first-time-change-password`, { data: { tempToken: login.tempToken, currentPassword: p.temporary, newPassword: password } })).json();
        expect(changed.status, JSON.stringify(changed)).toBe(true);
      } finally {
        await own.dispose();
      }
      return { ...p, password };
    });
  },
});

const signInForm = async (page, userName, password) => {
  await page.goto("/admin/sign-in");
  await page.getByPlaceholder("Enter your username").fill(userName);
  await page.getByPlaceholder("Enter your password").fill(password);
  await page.getByRole("button", { name: /^Sign In/ }).click();
};
/** The top bar's "Hello, <name>" (opens the user panel) */
const hello = (page, name) => page.getByRole("button", { name: new RegExp("^Hello,\\s*" + name) });
const signedInAs = async (page, name) => {
  await expect(page).toHaveURL(/\/admin\/dashboard$/, { timeout: 20_000 });
  await expect(hello(page, name)).toBeVisible({ timeout: 15_000 });
};
const link = (page, name) => page.getByRole("link", { name, exact: true });
const folder = (page, name) => page.getByRole("button", { name, exact: true }).first();
const token = (page) => page.evaluate(() => window.localStorage.getItem("admin_accessToken"));

it("sign-in: a wrong password is refused on the form (no token kept); the right one opens the app", async ({ fresh, member, request }) => {
  const ravi = await member(REQUESTER);
  const page = await fresh("ravi");
  await signInForm(page, ravi.userName, "Wrong@2026");
  await expect(page.getByText("Invalid credentials").first()).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
  expect(await token(page)).toBeNull();

  await signInForm(page, ravi.userName, ravi.password);
  await signedInAs(page, ravi.name);
  const stored = await token(page);
  expect(stored).toBeTruthy();
  const me = await (await request.get(`${API}/admin/auth/currentUser`, { headers: { Authorization: `Bearer ${stored}` } })).json();
  expect(me).toMatchObject({ status: true, data: { userName: ravi.userName, name: ravi.name } });
  expect(me.data._id).toMatch(/^[0-9a-f]{24}$/);
});

it("first login: the temporary password asks for a new one; after the change the user signs in with it", async ({ fresh, person }) => {
  const ravi = await person(REQUESTER);
  const page = await fresh("ravi");
  await signInForm(page, ravi.userName, ravi.temporary);
  await expect(page.getByRole("heading", { name: "Set Your Password" })).toBeVisible();
  await expect(page.getByPlaceholder("Enter current password")).toHaveValue(ravi.temporary);
  await page.getByPlaceholder("Enter new password").fill(NEW_PASSWORD);
  await page.getByPlaceholder("Confirm new password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: /^Update Password/ }).click();
  await expect(page.getByText("Password Updated").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Welcome Back!" })).toBeVisible();
  // The change signed in and out again (the screen's own flow): nothing kept
  expect(await token(page)).toBeNull();

  // The temporary password no longer works; the new one does
  await signInForm(page, ravi.userName, ravi.temporary);
  await expect(page.getByText("Invalid credentials").first()).toBeVisible();
  await signInForm(page, ravi.userName, NEW_PASSWORD);
  await signedInAs(page, ravi.name);
});

it("sign-out: from the user panel back to the sign-in page; the app is closed to the window until it signs in again", async ({ fresh, member, request }) => {
  const ravi = await member(REQUESTER);
  const page = await fresh("ravi");
  await signInForm(page, ravi.userName, ravi.password);
  await signedInAs(page, ravi.name);
  const before = await token(page);

  await hello(page, ravi.name).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await expect(page).toHaveURL(/\/admin\/sign-in$/, { timeout: 15_000 });
  expect(await token(page)).toBeNull();
  await page.goto("/admin/profile");
  await expect(page).toHaveURL(/\/admin\/sign-in$/);
  await expect(page.getByRole("button", { name: /^Sign In/ })).toBeVisible();

  // The token the window had: the platform ends its session at logout; the current app's logout only clears the
  // browser's copy (its token stays valid until it expires): the intended change
  const after = await request.get(`${API}/admin/auth/currentUser`, { headers: { Authorization: `Bearer ${before}` } });
  expect(after.status()).toBe(PLATFORM ? 401 : 200);
});

it("session: a session ended elsewhere (password reset by an administrator) or a broken token sends the window to sign in, no white screen", async ({ fresh, member, admin, log }) => {
  // The screens log the refused current-user check themselves (App.jsx "Auth error", Profile.jsx), on both apps
  log.allowed.push(/^Auth error: /, /^Error fetching current user: /);
  const ravi = await member(REQUESTER);
  const page = await fresh("ravi");
  await signInForm(page, ravi.userName, ravi.password);
  await signedInAs(page, ravi.name);
  await page.goto("/admin/profile");
  await expect(hello(page, ravi.name)).toBeVisible();

  // The administrator gives a new temporary password: every session of the user ends (both apps)
  expect((await (await admin.post(`/user/${ravi.id}/reset-password`)).json()).status).toBe(true);
  await page.reload();
  await expect(page).toHaveURL(/\/admin\/sign-in$/, { timeout: 15_000 });
  expect(await token(page)).toBeNull();
  expect((await page.locator("#root").innerText()).trim().length).toBeGreaterThan(20);

  // A token that is not one (tampered, from another server)
  await page.evaluate(() => window.localStorage.setItem("admin_accessToken", "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6IjAwMCJ9.invalid"));
  await page.goto("/admin/profile");
  await expect(page).toHaveURL(/\/admin\/sign-in$/, { timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^Sign In/ })).toBeVisible();
});

it("sidebar: a Super Admin sees Inventory, Stores and Stock; Quality Inspection a folder; Setup hidden; a link opens its page", async ({ page, log }) => {
  watch(page, "admin", log);
  await page.goto("/admin/profile");
  await expect(hello(page, "E2E Admin")).toBeVisible({ timeout: 15_000 });
  for (const section of ["Inventory", "Stores", "Stock"]) await expect(folder(page, section)).toBeVisible();
  // One section open at a time; a section opens by itself only on a page inside it: open each in turn
  await folder(page, "Inventory").click();
  for (const name of ["Material Requisition", "Review", "Vendor RFQ", "Purchase Order", "Gate Entry", "Goods Receipt (GRN)"]) await expect(link(page, name)).toBeVisible();
  for (const name of ["Quality Check", "Purchase Return", "Debit Note"]) await expect(link(page, name)).toHaveCount(0);
  for (const name of ["Setup", "Returns"]) await expect(folder(page, name)).toHaveCount(0);
  await folder(page, "Quality Inspection").click();
  for (const name of ["Quality Check", "Purchase Return", "Debit Note"]) await expect(link(page, name)).toBeVisible();
  await folder(page, "Stores").click();
  for (const name of ["Material Issue", "Stock Transfer", "Stock Adjustment"]) await expect(link(page, name)).toBeVisible();
  await folder(page, "Stock").click();
  for (const name of ["Stock Balance", "Stock Aging", "Quarantine", "Ledger Check"]) await expect(link(page, name)).toBeVisible();
  await folder(page, "Inventory").click();
  await link(page, "Material Requisition").click();
  await expect(page).toHaveURL(/\/admin\/inventory\/material-requisition$/);
  await expect(page.getByRole("heading", { name: FORBIDDEN })).toHaveCount(0);
});

it("sidebar follows the rights: the requester sees only his MR pages, the approver his Review too; nobody sees what he may not open", async ({ fresh, member }) => {
  const ravi = await member(REQUESTER);
  const asha = await member(APPROVER);
  const r = await fresh("ravi");
  await signInForm(r, ravi.userName, ravi.password);
  await signedInAs(r, ravi.name);
  await r.goto("/admin/profile");
  await expect(folder(r, "Inventory")).toBeVisible();
  await folder(r, "Inventory").click();
  await expect(link(r, "Material Requisition")).toBeVisible();
  for (const name of ["Review", "Vendor RFQ", "Quotation Review", "Purchase Order", "Gate Entry", "Goods Receipt (GRN)"]) await expect(link(r, name)).toHaveCount(0);
  for (const section of ["Stores", "Stock", "Quality Inspection"]) await expect(folder(r, section)).toHaveCount(0);

  const a = await fresh("asha");
  await signInForm(a, asha.userName, asha.password);
  await signedInAs(a, asha.name);
  await a.goto("/admin/profile");
  await folder(a, "Inventory").click();
  for (const name of ["Material Requisition", "Review"]) await expect(link(a, name)).toBeVisible();
  for (const name of ["Vendor RFQ", "Purchase Order"]) await expect(link(a, name)).toHaveCount(0);
});

it("route guards: pages outside the role show the 403 page; pages inside open; the home page follows the rights", async ({ fresh, member, page, log }) => {
  const ravi = await member(REQUESTER);
  const r = await fresh("ravi");
  await signInForm(r, ravi.userName, ravi.password);
  await signedInAs(r, ravi.name);
  // No dashboard right: the app's home is his profile, the dashboard itself is closed
  await expect(r.getByRole("heading", { name: FORBIDDEN })).toBeVisible();
  await r.goto("/admin");
  await expect(r).toHaveURL(/\/admin\/profile$/);
  const blocked = [];
  for (const url of ["/admin/inventory/review", "/admin/inventory/purchase-order", "/admin/inventory/vendor-rfq", "/admin/inventory/grn/new", "/admin/user", "/admin/role", "/admin/inventory/stock-adjustment/new"]) {
    await r.goto(url);
    await expect(r.getByRole("heading", { name: FORBIDDEN }), url).toBeVisible();
    await expect(r.getByText("Your role does not include permission for this page. Ask an administrator if you need it.")).toBeVisible();
    blocked.push(url);
  }
  expect(blocked).toHaveLength(7);
  for (const url of ["/admin/inventory/material-requisition", "/admin/inventory/material-requisition/new", "/admin/profile"]) {
    await r.goto(url);
    await expect(r).toHaveURL(new RegExp(`${url}$`));
    await expect(r.getByRole("heading", { name: FORBIDDEN }), url).toHaveCount(0);
  }

  // The Super Admin: every page open, home the dashboard
  watch(page, "admin", log);
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/admin\/dashboard$/);
  for (const url of ["/admin/user", "/admin/inventory/review", "/admin/inventory/purchase-order"]) {
    await page.goto(url);
    await expect(hello(page, "E2E Admin")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: FORBIDDEN }), url).toHaveCount(0);
  }
});
