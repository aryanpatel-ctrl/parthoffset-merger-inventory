/**
 * The Orders list and an order's page (owner 2026-11-09: clarity over complexity, action-oriented): tabs by status with
 * their counts, the key columns, search; a row opens the order's page. There: its number, status and key facts on top;
 * Complete order is the main action while it is pending (it makes the SOB, shown in the flow); Edit opens the form;
 * Cancel order asks a reason; its history in words.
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

test("the list: tabs with counts, key columns, search; a row opens the order; Complete order makes its SOB; history; Edit", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, m, tag);

  await page.goto("/admin/order-received");
  const list = page.getByTestId("order-list");
  // Pending first, with its count
  await expect(list.getByRole("tab", { name: /^Pending \d+/ })).toHaveAttribute("aria-selected", "true");
  await expect(list.getByRole("columnheader")).toHaveText(["Order No", "PO No", "Date", "Client", "Product", "Category", "Quantity", "Job Type", "Due", "Status", "Actions"]);
  await page.getByLabel("Search orders").fill(`OD/${tag}`);
  const row = list.getByTestId(`order-row-${order.orderNo}`);
  await expect(row).toBeVisible({ timeout: 30_000 });
  await expect(row).toContainText(`OD/${tag}`);
  await expect(row).toContainText("New Job");
  // The one list look (owner 2026-11-09): a header sorts, the second click turns it, the third leaves it; a filter is kept in the address
  const quantity = list.getByRole("columnheader", { name: "Quantity" });
  await quantity.click();
  await expect(quantity).toHaveAttribute("aria-sort", "ascending");
  await expect(page).toHaveURL(/sort=quantity/);
  await quantity.click();
  await expect(quantity).toHaveAttribute("aria-sort", "descending");
  await quantity.click();
  await expect(quantity).toHaveAttribute("aria-sort", "none");
  await list.getByLabel("Category").selectOption({ label: "Box" });
  await expect(page).toHaveURL(/categoryId=/);
  await expect(row).toBeVisible();
  await page.reload();
  await expect(list.getByLabel("Category")).not.toHaveValue("");
  await expect(row).toBeVisible({ timeout: 30_000 });
  // Its ⋯ opens it, or its form while pending
  await row.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "Edit" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(row).toContainText("2,500");
  await expect(row).toContainText("Pending");
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/admin/order-received/view/${idOf(order)}$`));

  // The order's page: head, key facts, the next step as its main action
  await expect(page.getByRole("heading", { name: order.orderNo })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("order-status")).toHaveText("Pending");
  await expect(page.getByTestId("order-facts")).toContainText("2,500 pieces");
  await expect(page.getByTestId("order-facts")).toContainText(`OD/${tag}`);
  await page.getByRole("button", { name: "Complete order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Complete");
  // Its SOB is made: the flow links it
  const flow = page.getByTestId("flow-path");
  await expect(flow.locator('[aria-current="page"]')).toHaveText(order.orderNo);
  await expect(flow.getByRole("link", { name: /^SOB-/ })).toBeVisible();
  const doc = page.getByTestId("order-doc");
  for (const section of ["Customer and PO", "Product", "Quantity and delivery"]) await expect(doc).toContainText(section);
  await expect(doc).toContainText(/Amount\s*₹[\d,]+\.\d{2}/);
  await expect(doc).not.toContainText("Extra notes");

  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByTestId("change-history")).toContainText("Moved: Pending → Complete");
  await expect(page.getByTestId("change-history")).toContainText("Made");

  // Complete now: Edit is its main action; the list shows it under Complete
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/order-received/update/${idOf(order)}$`));
  await page.goto("/admin/order-received");
  await list.getByRole("tab", { name: /^Complete \d+/ }).click();
  await page.getByLabel("Search orders").fill(`OD/${tag}`);
  await expect(list.getByTestId(`order-row-${order.orderNo}`)).toContainText("Complete");
});

test("an order is cancelled from its page with a reason; the list shows it under Cancelled", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, m, `X${tag}`, 900);
  await page.goto(`/admin/order-received/view/${idOf(order)}`);
  await expect(page.getByRole("heading", { name: order.orderNo })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Cancel order…" }).click();
  // The one reason dialog: it says how long the reason must be, and refuses an empty one in words
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("At least 5 characters");
  await confirm.getByRole("button", { name: "Cancel order" }).click();
  await expect(confirm).toContainText("A reason is required");
  await confirm.getByLabel("Reason").fill("Client withdrew the PO");
  await confirm.getByRole("button", { name: "Cancel order" }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Cancelled");
  // Nothing more to do on it: no Complete, no Edit
  await expect(page.getByRole("button", { name: "Complete order" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);

  await page.goto("/admin/order-received");
  await page.getByTestId("order-list").getByRole("tab", { name: /^Cancelled \d+/ }).click();
  await page.getByLabel("Search orders").fill(`OD/X${tag}`);
  await expect(page.getByTestId(`order-row-${order.orderNo}`)).toContainText("Cancelled");
});
