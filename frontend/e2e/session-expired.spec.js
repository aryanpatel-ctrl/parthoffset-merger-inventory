/**
 * An ended session (Phase 1e; Frappe: handle_session_expired): the page stays, a sign-in dialog opens over it, and
 * signed in again the person carries on with what they typed
 */
import { test, expect, API } from "./fixtures";

const CONTROL = API.replace(/:(\d+)$/, (_, port) => `:${Number(port) + 1}`);

// its page (Downtime Analysis) was removed with manufacturing (2026-12-24): needs a kept page on the platform's own loader
test.skip("A session that ends while a page is open: sign in again over the page, what was typed is kept", async ({ pageAs, seed }) => {
  const user = await seed.createUser({ name: "Session User", permissions: ["jobcardgenerate_read"] });
  const password = "Session#2026pass";
  expect((await (await seed.control.post(`${CONTROL}/set-password`, { data: { userId: user.id, password } })).json()).ok).toBe(true);
  // A new password ends the user's sessions: a fresh one by signing in
  const login = await (await seed.control.post(`${API}/compat/admin/auth/login`, { data: { userName: user.userName, password } })).json();
  expect(login.accessToken).toBeTruthy();
  const page = await pageAs(login.accessToken);
  // A page on the platform's own loader (the Job Sheet style lists' loader sends a lost session to the login page)
  await page.goto("/admin/manufacturing/downtime-analysis");
  await expect(page.getByTestId("downtime-analysis")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("From").fill("2026-11-01");

  // The session ends (its token no longer good); the next read is refused
  await page.evaluate(() => window.localStorage.setItem("admin_accessToken", "ended"));
  await page.getByLabel("From").fill("2026-11-02");
  const dialog = page.getByTestId("sign-in-again");
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/admin\/manufacturing\/downtime-analysis/);
  await expect(dialog.getByLabel("User name")).toHaveValue(user.userName);

  // A wrong password is said in the dialog; the right one signs in and the page carries on
  await dialog.getByLabel("Password").fill("not it");
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Password").fill(password);
  await dialog.getByRole("button", { name: "Sign in" }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(page.getByLabel("From")).toHaveValue("2026-11-02");
  await expect(page).toHaveURL(/\/admin\/manufacturing\/downtime-analysis/);
});
