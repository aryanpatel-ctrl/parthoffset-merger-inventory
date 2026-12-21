/**
 * Authorised operators through the screens (owner 2026-12-21, plan.txt step 15), on the owner's dev app: Employees →
 * an operator's skill given a date in the past → their card's Start shows them not authorised, with why → the date
 * cleared again (dev left as it was). Screenshots to OS_SHOTS (a folder).
 *
 *   LIVE_TOKEN=… OS_PERSON=OPR005 OS_CARD=OPC-2026-27-0295 npx playwright test -c playwright.live.config.js operator-skills
 */
/* global process */
import { expect, test } from "@playwright/test";
import { apiClient, say } from "./live-support";

const token = process.env.LIVE_TOKEN;
const code = process.env.OS_PERSON || "OPR005";
const cardNumber = process.env.OS_CARD || "OPC-2026-27-0295";
const shots = process.env.OS_SHOTS || "test-results-live/os";

test("Operator skills: a skill run out keeps the operator off Start", async ({ page }) => {
  test.skip(!token, "LIVE_TOKEN is needed");
  await page.addInitScript((t) => window.localStorage.setItem("admin_accessToken", t), token);
  const api = await apiClient(token);
  const people = await api.get("/inventory/floor-people", { q: code });
  const person = (people.data ?? people).find((p) => p.code === code);
  expect(person, `${code} on dev`).toBeTruthy();
  const card = (await api.get("/operation-cards", { q: cardNumber })).data.find((c) => c.number === cardNumber);
  expect(card, `${cardNumber} on dev`).toBeTruthy();

  const editSkill = async (date) => {
    await page.goto("/admin/floor-people");
    await page.getByPlaceholder(/search/i).first().fill(code);
    const row = page.getByRole("row").filter({ hasText: code });
    await row.getByRole("button", { name: "Actions" }).click();
    await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "Edit" }).click();
    const skills = page.getByTestId("floor-person-skills");
    await expect(skills).toBeVisible();
    await skills.locator('input[type="date"]').first().fill(date);
    await page.screenshot({ path: `${shots}/${date ? "1-skill-dated" : "4-skill-cleared"}.png` });
    await page.getByRole("button", { name: "Save" }).click();
    await expect(skills).toBeHidden();
  };

  try {
    await editSkill("2026-01-31");
    const after = await api.get(`/inventory/floor-people/${person._id}`);
    say(null, `skills now ${JSON.stringify(after.skills.map((k) => [k.operation, k.validUntil]))}`);
    expect(after.skills.some((k) => k.validUntil === "2026-01-31")).toBe(true);

    await page.goto(`/admin/manufacturing/operation-cards/${card._id}`);
    await page.getByRole("button", { name: "Start", exact: true }).first().click();
    const dialog = page.getByTestId("start-dialog");
    await expect(dialog).toBeVisible();
    const refused = dialog.locator("option[disabled]", { hasText: person.name });
    await expect(refused).toHaveCount(1);
    say(null, `Start offers ${person.name} as: ${(await refused.innerText()).trim()} (${await refused.getAttribute("title")})`);
    await page.screenshot({ path: `${shots}/2-start-refused.png` });
    await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  } finally {
    await editSkill("");
    const back = await api.get(`/inventory/floor-people/${person._id}`);
    say(null, `restored: ${JSON.stringify(back.skills.map((k) => [k.operation, k.validUntil]))}`);
    expect(back.skills.every((k) => !k.validUntil)).toBe(true);
  }
});
