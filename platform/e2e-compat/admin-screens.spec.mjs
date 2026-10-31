/**
 * The users admin, audit logs, dashboard, notifications and report screens of the current app (phase S4), on the
 * current app AND on the platform (its compatibility layer). Records are made through the current app's API, then
 * the screens show them: Users (list, form), Roles, Permission, Department and Designation (list, form, the list's
 * Cancel and Cancelled Records), Audit Logs, the dashboard, Notifications, Pending Qty, Product-Wise Progress; the
 * report downloads answer an Excel file. Run from frontend/:
 *
 *   PW_TEST_DIR=../platform/e2e-compat PW_API_PORT=4674 npx playwright test admin-screens                       the current app
 *   PW_TEST_DIR=../platform/e2e-compat PW_TARGET=platform PW_API_PORT=4644 npx playwright test admin-screens    the platform
 *
 * Every window is watched: an uncaught page error or a 5xx answer fails the test, and so does a 404 on one of this
 * phase's paths. Routes of other phases the app shell calls (S2's inventory and its masters) may answer 404 on the
 * platform: listed on the test, not failures.
 */
import { test, expect, API } from "../../frontend/e2e/fixtures.js";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** This phase's paths: none may be missing on either app */
const S4_PATH = /^\/(compat\/)?admin\/(user|role|permission|department|designation|audit-logs|dashboard|notification|report-|order-received-download|sales-order-booking-report|custom-api|location)/;

const watch = (page) => {
  const log = { pageerror: [], server5xx: [], notFound: [], ownNotFound: [] };
  page.on("pageerror", (e) => (/^Cannot (GET|POST|PUT|PATCH|DELETE) \/compat\/admin\//.test(e.message) ? log.notFound.push(e.message.slice(0, 160)) : log.pageerror.push(e.message.slice(0, 300))));
  page.on("response", (r) => {
    if (!r.url().startsWith(API)) return;
    const path = r.url().replace(API, "").replace(/\?.*$/, "");
    if (r.status() >= 500) log.server5xx.push(`${r.request().method()} ${path} → ${r.status()}`);
    else if (r.status() === 404) (S4_PATH.test(path) ? log.ownNotFound : log.notFound).push(`${r.request().method()} ${path}`);
  });
  return log;
};
const values = (page) => page.locator("input, textarea").evaluateAll((els) => els.map((e) => e.value));
const row = (page, text) => page.getByRole("row").filter({ hasText: text });

test("users admin: users, roles, rights, departments and designations on their lists and forms; Cancel and Cancelled Records", async ({ page, api }) => {
  test.setTimeout(180_000);
  const log = watch(page);
  const tag = `S4${Date.now() % 100000}`;
  const dept = await api.post("/department", { name: `Stores ${tag}`, status: 1 });
  const desig = await api.post("/designation", { name: `Helper ${tag}`, status: 1 });
  const roles = await api.get("/role", { status: 1, limit: 500 });
  const anyRole = (roles.data || roles).find((r) => r.roleName !== "Super Admin") || (roles.data || roles)[0];
  const user = await api.post("/user", { name: `Kiran ${tag}`, email: `patelaryan2707+kiran-${tag.toLowerCase()}@gmail.com`, userName: "", number: "9876543210", department: idOf(dept), designation: idOf(desig), roles: [idOf(anyRole)], status: 1 });
  expect(idOf(user)).toMatch(/^[0-9a-f]{24}$/);

  await test.step("Users: the list shows the new user; its form opens with its name", async () => {
    await page.goto("/admin/user");
    await expect(row(page, `Kiran ${tag}`)).toHaveCount(1, { timeout: 15_000 });
    await page.goto(`/admin/user/update/${idOf(user)}`);
    await expect.poll(() => values(page), { timeout: 15_000 }).toContain(`Kiran ${tag}`);
  });

  await test.step("Roles and the rights list", async () => {
    await page.goto("/admin/role");
    await expect(row(page, "Super Admin")).toHaveCount(1, { timeout: 15_000 });
    await page.goto(`/admin/role/update/${idOf(anyRole)}`);
    await expect.poll(() => values(page), { timeout: 15_000 }).toContain(anyRole.roleName);
    await page.goto("/admin/permission");
    await expect(page.getByRole("row").nth(1)).toBeVisible({ timeout: 15_000 });
  });

  await test.step("Department and Designation: list, form, the list's Cancel, Cancelled Records' revoke", async () => {
    await page.goto("/admin/department");
    await expect(row(page, `Stores ${tag}`)).toHaveCount(1, { timeout: 15_000 });
    await page.goto(`/admin/designation/update/${idOf(desig)}`);
    await expect.poll(() => values(page), { timeout: 15_000 }).toContain(`Helper ${tag}`);
    // The list's Cancel, as the screens send it; it leaves the Active list
    await api.put(`/designation/${idOf(desig)}`, { status: 3, editReasons: "merged", cancelReason: "merged" });
    await page.goto("/admin/designation");
    await expect(page.getByRole("row").first()).toBeVisible({ timeout: 15_000 });
    await expect(row(page, `Helper ${tag}`)).toHaveCount(0);
    // The Deleted tab's list (status=deleted), then Cancelled Records' revoke
    const deleted = await api.get("/designation", { status: "deleted", limit: 100 });
    expect((deleted.data || deleted).map((r) => r.name)).toContain(`Helper ${tag}`);
    await api.put(`/designation/${idOf(desig)}`, { status: 1, isRevoked: true });
    await page.goto("/admin/reports/cancelled-records");
    await expect(page.locator("body")).not.toBeEmpty();
    await page.goto("/admin/designation");
    await expect(row(page, `Helper ${tag}`)).toHaveCount(1, { timeout: 15_000 });
  });

  expect(log.pageerror, "uncaught page errors").toEqual([]);
  expect(log.server5xx, "5xx answers").toEqual([]);
  expect(log.ownNotFound, "this phase's paths missing").toEqual([]);
  test.info().annotations.push({ type: "other phases' routes not answered", description: [...new Set(log.notFound)].join("; ") || "none" });
});

test("audit logs, dashboard, notifications and reports: the screens open on the records made; the downloads are Excel files", async ({ page, api, seed, request }) => {
  test.setTimeout(180_000);
  const log = watch(page);
  const tag = `S4A${Date.now() % 100000}`;
  await api.post("/department", { name: `Audit ${tag}`, status: 1 });

  await test.step("Audit Logs: the department's creation by E2E Admin", async () => {
    await page.goto("/admin/audit-logs");
    await expect(row(page, "New record created").filter({ hasText: "E2E Admin" }).first()).toBeVisible({ timeout: 15_000 });
    const modules = await api.get("/audit-logs/modules");
    expect(modules).toContain("Department");
  });

  await test.step("The dashboard, Notifications, Pending Qty and Product-Wise Progress open", async () => {
    for (const path of ["/admin/dashboard", "/admin/notifications", "/admin/pendingqtyreport", "/admin/detailedproductwiseprogressreport", "/admin/jobcardschedullingreport"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("heading", { name: "You don't have access to this page" })).toHaveCount(0);
      await expect(page.locator("body")).not.toBeEmpty();
    }
  });

  await test.step("The report downloads answer an Excel file", async () => {
    for (const path of ["/report-pending-qty/pending-qty-download?status=all", "/order-received-download/order-received?status=pending", "/report-artwork/artwork?status=all",
      "/report-foils/foils?status=complete", "/report-die-drawing/die-drawing?status=active", "/report-jobcard/job-card?status=completed"]) {
      const res = await request.get(`${API}/admin${path}`, { headers: { Authorization: `Bearer ${seed.token}` } });
      expect([path, res.status(), res.headers()["content-type"]?.split(";")[0]]).toEqual([path, 200, XLSX]);
    }
  });

  expect(log.pageerror, "uncaught page errors").toEqual([]);
  expect(log.server5xx, "5xx answers").toEqual([]);
  expect(log.ownNotFound, "this phase's paths missing").toEqual([]);
  test.info().annotations.push({ type: "other phases' routes not answered", description: [...new Set(log.notFound)].join("; ") || "none" });
});
