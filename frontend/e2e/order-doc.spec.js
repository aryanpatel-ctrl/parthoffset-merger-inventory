/**
 * The Orders list and the order's page (owner 2026-12-25: the order's page is its form, /order-received/update/:id; the
 * separate order page is removed and its old links open the form). The list (Pending and Completed, the key columns,
 * search; the Order No opens the form; the row's ⋮: View in a popup, Edit, Cancel, and Hold / Resume, Close short /
 * Reopen for dispatch, Create Job Sheet as the order allows). The form: Order Status Pending / Complete saved with Update
 * Order (Complete makes the SOB); its flow and history under it.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;

const newOrder = async (api, m, tag, quantity = 2500) => {
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `OD/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: quantity, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  return Array.isArray(created) ? created[0] : created;
};

/** The Order Status box of the form: a CustomSelect (a menu) */
const chooseStatus = async (page, word) => {
  const box = page.getByRole("group").filter({ has: page.getByText("Order Status", { exact: true }) }).last();
  await box.getByRole("button").first().click();
  await page.getByRole("menuitem", { name: word, exact: true }).click();
  await expect(page.locator(".chakra-menu__menuitem:visible")).toHaveCount(0);
};

test("the list: Pending / Completed, key columns, search; View opens a popup; the Order No opens its form: Complete there makes its SOB; its flow and history", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, m, tag);

  await page.goto("/admin/order-received");
  // Pending first
  await expect(page.locator("thead th")).toHaveText(["Order No", "Date", "Client", "Product", "PO", "Category", "Qty", "Job Type", "Or Status", "Actions"]);
  await page.getByPlaceholder("Search").fill(`OD/${tag}`);
  const row = page.locator("tbody tr").filter({ hasText: order.orderNo }).filter({ hasText: `OD/${tag}` });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText(`OD/${tag}`);
  await expect(row).toContainText("New Job");
  await expect(row).toContainText("2500");
  await expect(row).toContainText("Pending");
  // A category narrows it
  await page.getByLabel("Category").selectOption({ label: "Box" });
  await expect(row).toBeVisible({ timeout: 30_000 });
  // Its Actions: Edit while pending, View opens the form read-only in a popup
  await row.getByRole("button", { name: "Actions" }).click();
  await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();
  await page.getByRole("button", { name: "View" }).click();
  const popup = page.getByRole("dialog");
  await expect(popup).toContainText("View Details");
  await expect(popup.getByLabel("P.O. NO")).toHaveValue(`OD/${tag}`);
  await popup.getByText("Close", { exact: true }).click();

  // The Order No opens its form (the order's page)
  await row.getByRole("link", { name: order.orderNo }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/order-received/update/${idOf(order)}$`), { timeout: 30_000 });
  await expect(page.getByPlaceholder("Enter P.O. NO")).toHaveValue(`OD/${tag}`, { timeout: 30_000 });
  // Update Order waits for a change; Complete chosen, saved: back to the list
  const update = page.getByRole("button", { name: "Update Order" });
  await expect(update).toBeDisabled();
  await chooseStatus(page, "Complete");
  await expect(update).toBeEnabled();
  await update.click();
  await expect(page).toHaveURL(/\/order-received$/, { timeout: 30_000 });

  // Its SOB is made: the form's flow links it; its history says it
  await page.goto(`/admin/order-received/update/${idOf(order)}`);
  const flow = page.getByTestId("flow-path");
  await expect(flow.locator('[aria-current="page"]')).toHaveText(order.orderNo, { timeout: 30_000 });
  await expect(flow.getByRole("link", { name: /^SOB-/ })).toBeVisible();
  await expect(page.getByTestId("change-history")).toContainText("Moved: Pending → Complete");
  await expect(page.getByTestId("change-history")).toContainText("Made");
  // The old page's address opens the form
  await page.goto(`/admin/order-received/view/${idOf(order)}`);
  await expect(page).toHaveURL(new RegExp(`/admin/order-received/update/${idOf(order)}$`), { timeout: 30_000 });

  // The list shows it under Completed; its ⋮ holds Hold, Close short and Create Job Sheet
  await page.goto("/admin/order-received");
  await page.getByRole("button", { name: "Completed", exact: true }).click();
  await page.getByPlaceholder("Search").fill(`OD/${tag}`);
  const done = page.locator("tbody tr").filter({ hasText: `OD/${tag}` });
  await expect(done).toContainText("Complete", { timeout: 30_000 });
  await done.getByRole("button", { name: "Actions" }).click();
  for (const id of ["order-job-sheet", "order-hold", "order-close-short"]) await expect(page.getByTestId(id)).toBeVisible();
  // Hold: a reason; then Resume takes its place
  await page.getByTestId("order-hold").click();
  const ask = page.getByRole("alertdialog");
  await ask.getByLabel("Reason").fill("Payment overdue");
  await ask.getByRole("button", { name: "Put on hold" }).click();
  await expect(ask).toHaveCount(0, { timeout: 30_000 });
  await done.getByRole("button", { name: "Actions" }).click();
  await expect(page.getByTestId("order-resume")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("order-hold")).toHaveCount(0);
});

test("an order is cancelled from the list with a reason; the list no longer shows it; its old page link opens it read-only", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, m, `X${tag}`, 900);
  await page.goto("/admin/order-received");
  await page.getByPlaceholder("Search").fill(`OD/X${tag}`);
  const row = page.locator("tbody tr").filter({ hasText: `OD/X${tag}` });
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.getByRole("button", { name: "Actions" }).click();
  // The ⋮ menu: View, Edit, then the Cancel icon (its name is its hover text only)
  await page.locator(".chakra-popover__body:visible").getByRole("button").nth(2).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Cancel This Record");
  // A reason from Master › Reasons (Other: typed)
  await confirm.getByText("Select Reason").click();
  await page.getByRole("menuitem").first().click();
  const other = confirm.getByPlaceholder("Type the reason...");
  if (await other.isVisible().catch(() => false)) await other.fill("Client withdrew the PO");
  await confirm.getByRole("button", { name: "Submit" }).click();
  await expect(confirm).toHaveCount(0, { timeout: 30_000 });

  // The list holds the open orders (Pending, Completed): a cancelled one is in neither
  for (const tab of ["Pending", "Completed"]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    await page.getByPlaceholder("Search").fill(`OD/X${tag}`);
    await expect(page.locator("tbody tr").filter({ hasText: `OD/X${tag}` })).toHaveCount(0);
  }
  // Its form only reads: no Update Order
  await page.goto(`/admin/order-received/view/${idOf(order)}`);
  await expect(page.getByPlaceholder("Enter P.O. NO")).toHaveValue(`OD/X${tag}`, { timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Update Order" })).toHaveCount(0);
});
