/**
 * Customer POs (final flow, step 1): a PO received with its lines and file, changed, accepted into Orders, cancelled, and
 * an Order taken directly joining its PO. Every control of the screen is used.
 */
import { test, expect } from "./fixtures";

const said = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const dialog = (page) => page.getByRole("dialog");
const pickSearch = async (page, testId, words) => {
  await page.getByTestId(testId).getByRole("button").first().click();
  await page.getByPlaceholder("Search...").last().fill(words);
  await page.locator(".chakra-menu__menuitem:visible").filter({ hasText: words }).first().click();
};
const pick = async (page, testId, words) => {
  await page.getByTestId(testId).getByRole("button").first().click();
  await page.locator(".chakra-menu__menuitem:visible").filter({ hasText: words }).first().click();
};
/** A row's ⋯ menu item */
const fromMenu = async (page, row, item) => {
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const orderFor = (api, m, poNo, quantity, extra = {}) => api.post("/order-received", {
  date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo,
  poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: quantity, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${poNo}-${quantity}`, ...extra,
});

test("a PO is received with its lines, refused when incomplete, changed, its file attached, accepted into Orders, and cancelled only once those go", async ({ page, seed }) => {
  await seed.seedOrderMasters();
  const po = `CPO${Date.now() % 100000}`;
  const later = new Date(Date.now() + 40 * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  await page.goto("/admin/dashboard");
  await page.getByRole("link", { name: "Customer POs" }).first().click();

  await page.getByRole("button", { name: "Add customer PO" }).click();
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await said(page, "Which client sent it?");
  await pickSearch(page, "po-client", "Mehta");
  await dialog(page).getByLabel("PO number").fill(po);
  await pick(page, "po-mode", "mail");
  await dialog(page).getByLabel("Requested delivery").fill(later);
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await said(page, "Line 1: choose the product");
  await pickSearch(page, "po-line-1-product", "Paracetamol");
  await pick(page, "po-line-1-paper", "Art Card");
  await dialog(page).getByLabel("Line 1 pieces").fill("1000");
  await dialog(page).getByRole("button", { name: "Add product" }).click();
  await dialog(page).getByRole("button", { name: "Remove line 2" }).click();
  await dialog(page).getByLabel("Notes").fill("By email");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await said(page, "Customer PO saved");

  const row = page.locator('[data-testid^="po-"]').filter({ hasText: po });
  await expect(row).toContainText("Draft");
  await expect(row).toContainText("1,000");

  // A second entry of the same PO is refused
  await page.getByRole("button", { name: "Add customer PO" }).click();
  await pickSearch(page, "po-client", "Mehta");
  await dialog(page).getByLabel("PO number").fill(` ${po.toLowerCase()} `);
  await pick(page, "po-mode", "mail");
  await pickSearch(page, "po-line-1-product", "Paracetamol");
  await dialog(page).getByLabel("Line 1 pieces").fill("5");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await said(page, "is already entered");
  await dialog(page).getByRole("button", { name: "Close" }).click();

  // Waiting: Draft (ERPNext's word) counts it; its one action is Accept, the rest in its menu
  await expect(page.getByRole("tab", { name: /^Draft/ })).toBeVisible();
  await fromMenu(page, row, "Change");
  await expect(dialog(page).getByTestId("po-totals")).toContainText("1,000 pieces");
  await dialog(page).getByLabel("Line 1 pieces").fill("1500");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("1,500");

  // Saved, the new PO is already open below its row: its products and the box for its PO file
  await expect(row.getByRole("button", { name: "Hide products" })).toBeVisible();
  const orders = page.locator('[data-testid^="orders-"]');
  await expect(orders).toContainText("Not ordered yet");
  await page.locator('input[type="file"]').first().setInputFiles({ name: "customer-po.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 test") });
  await expect(page.getByText("customer-po.pdf").first()).toBeVisible();

  await row.getByRole("button", { name: "Accept" }).click();
  await said(page, "its Orders are made");
  await expect(row).toContainText("To Deliver");
  await expect(orders).toContainText("Order Received");
  // Dates in words, as on every cleaned page: 19 Dec 2026
  await expect(orders).toContainText(new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${later}T00:00:00Z`)));
  await expect(row.getByRole("button", { name: "Accept" })).toHaveCount(0);
  await row.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "Change" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Cancel PO" }).click();
  await page.getByRole("alertdialog").getByLabel("Reason").fill("Client withdrew it");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel this PO" }).click();
  // Refused: the server's reason shows in the dialog, which stays open
  await expect(page.getByRole("alertdialog")).toContainText("Cancel its Orders first");
});

test("Orders taken directly read as one PO, are searched, opened and hidden again", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const po = `DIR${Date.now() % 100000}`;
  await orderFor(api, m, po, 1000);
  // The same PO and product again on purpose: the duplicate PO warning confirmed
  await orderFor(api, m, ` ${po.toLowerCase()} `, 2000, { confirmDuplicate: true });
  await page.goto("/admin/customer-pos");

  const row = page.locator('[data-testid^="po-"]').filter({ hasText: po });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("3,000");
  await expect(row).toContainText("To Deliver");

  await row.getByRole("button", { name: "Show products" }).click();
  const orders = page.locator('[data-testid^="orders-"]');
  await expect(orders.locator("tbody tr").first()).toContainText("Order Received");
  await row.getByRole("button", { name: "Hide products" }).click();
  await expect(orders).toHaveCount(0);

  const box = page.getByLabel("Search customer POs");
  await box.fill("no such po");
  await expect(page.getByText("No customer POs here.")).toBeVisible();
  await box.click();
  await box.selectText();
  await box.press("Backspace");
  await expect(box).toHaveValue("");
  await expect(row).toHaveCount(1);

  await row.getByRole("button", { name: "Show products" }).click();
  // An Order opens in its form: there is no separate order page (owner 2026-12-25)
  const order = orders.getByRole("link", { name: /^OR-/ }).first();
  const orderNo = (await order.innerText()).trim();
  await order.click();
  await expect(page).toHaveURL(/\/admin\/order-received\/update\//);
  await expect(page.getByText(orderNo).first()).toBeVisible();
});

test("a reader sees the POs and no action", async ({ seed, pageAs, api }) => {
  const m = await seed.seedOrderMasters();
  await orderFor(api, m, `RD${Date.now() % 100000}`, 100);
  const reader = await seed.createUser({ name: "PO Reader", permissions: ["orderreceivedreport_read"] });
  const page = await pageAs(reader.token);
  await page.goto("/admin/customer-pos");
  await expect(page.locator('[data-testid^="po-"]').first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Add customer PO" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "More" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Accept" })).toHaveCount(0);
});

test("the tabs: a received PO waits under Draft; cancelled, it moves to Cancelled with no action left", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const options = await api.get("/customer-pos/options");
  const poNo = `TAB${Date.now() % 100000}`;
  await api.post("/customer-pos", { plantId: options.plants[0]._id, clientId: m.client.id, orderModeId: m.email, poNo, poDate: new Date(Date.now() - 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), lines: [{ productId: m.product.id, paperTypeId: m.artCard, quantity: 400 }] });
  await page.goto("/admin/customer-pos");
  await page.getByRole("tab", { name: /^Draft/ }).click();
  const row = page.getByTestId(`po-${poNo}`);
  await expect(row).toContainText("Draft");
  await expect(row.getByRole("button", { name: "Accept" })).toBeVisible();
  await fromMenu(page, row, "Cancel PO");
  await page.getByRole("alertdialog").getByLabel("Reason").fill("Entered twice");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel this PO" }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("tab", { name: /^Cancelled/ }).click();
  await expect(row).toContainText("Cancelled");
  await expect(row.getByRole("button", { name: "Accept" })).toHaveCount(0);
  await expect(row.getByRole("button", { name: "More" })).toHaveCount(0);
});
