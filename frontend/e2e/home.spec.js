/**
 * The home page (owner 2026-11-09: at a glance, clarity over complexity, action-oriented): what needs attention, a card
 * per kind of waiting work with its count, the late or stuck ones first; a card opens its list on the right tab; what
 * has nothing waiting is listed quietly; the release check of open jobs fills in a moment later.
 */
import { test, expect } from "./fixtures";

test("the home page says what needs attention and each card opens its list", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  // An order still pending: it waits to be completed (its SOB made)
  await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `HOME/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });

  await page.goto("/admin/dashboard");
  await expect(page.getByTestId("home")).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^Good (morning|afternoon|evening)/);
  const attention = page.getByTestId("home-attention");
  const card = attention.getByTestId("home-card-ordersToComplete");
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Orders to complete");
  await expect(card).toContainText("Complete the order to make its SOB");
  await expect(page.getByTestId("home-summary")).toContainText(/need(s)? attention/);
  // No made-up figures, no charts: only what waits
  // Owner 2026-12-03: the dashboard's charts sit under the cards, in its own section; none among the cards
  await expect(page.getByTestId("home-attention").locator("canvas")).toHaveCount(0);
  await expect(page.getByTestId("home-dashboard").locator("canvas").first()).toBeVisible({ timeout: 30_000 });

  // What has nothing waiting is listed quietly, and opens too
  await page.getByRole("button", { name: /^Nothing waiting \(\d+\)/ }).click();
  await expect(page.getByTestId("home-clear")).toBeVisible();

  // The card opens its list, on the Pending tab, where the order is
  await card.click();
  await expect(page).toHaveURL(/\/admin\/order-received$/);
  await expect(page.getByRole("row").filter({ hasText: `HOME/${tag}` }).first()).toBeVisible({ timeout: 30_000 });
});
