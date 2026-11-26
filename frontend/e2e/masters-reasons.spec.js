/**
 * The lists a form offers come from the masters (owner 2026-11-21: "all the thing from the master, not anything hard
 * coded"): a rate change reason added on Master › Reasons is offered on the SOB beside the starting ones and saved; a
 * box style added on Master › Process Options is offered on the product form and kept.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;
const dialog = (page) => page.locator(".chakra-modal__content");
const saved = (page, words) => expect(page.locator(".chakra-alert").filter({ hasText: words }).first()).toBeVisible();
const pick = async (page, scope, showing, option) => {
  await scope.getByRole("button", { name: showing, exact: true }).click();
  await page.locator(".chakra-menu__menuitem:visible").getByText(option, { exact: true }).click();
};

test("Reasons: a rate change reason added on the master is offered on the SOB with the starting ones, and the rate is saved with it", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;

  // Master › Reasons: Paper shortage, a Rate change reason (the company's first own one: the starting list stays)
  await page.goto("/admin/reasons");
  await page.getByRole("button", { name: "Create" }).click();
  await pick(page, dialog(page), "Choose the kind", "Rate change");
  await dialog(page).getByLabel("Code").fill("PAPER_SHORT");
  await dialog(page).getByLabel("Reason").fill("Paper shortage");
  await expect(dialog(page).getByTestId("reason-documents")).toContainText("Purchase Order");
  await dialog(page).getByRole("button", { name: "Save" }).click();
  await saved(page, "Reason PAPER_SHORT saved");

  // An SOB whose rate changes: the reasons offered are the master's
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `RM/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-RM-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sob = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", boardDirection: "along_length", artWork: "new", dieCut: "yes", emboss: "no", cutting: "no", folding: "no", foilsFrontSide: "no", foilsBackSide: "no", frontLamination: [], backLamination: [],
    printingFrontSide: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] }, printingBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
  });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  const rate = page.getByPlaceholder("Enter Rate");
  await expect(rate).not.toHaveValue("", { timeout: 30_000 });
  await rate.fill("4.25");
  const reason = page.getByLabel("Reason for the rate change");
  await expect(reason.locator("option", { hasText: "Paper shortage" })).toHaveCount(1);
  await expect(reason.locator("option", { hasText: "Price Hike" })).toHaveCount(1);
  await reason.selectOption("Paper shortage");
  await page.getByRole("button", { name: /^Update Sales Order Booking/ }).click();
  await expect.poll(async () => (await api.get(`/order-received/${idOf(order)}`)).rate, { timeout: 30_000 }).toBe(4.25);
});

test("Process Options: a box style added on the master is offered on the product form and kept", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  await page.goto("/admin/process-options");
  await expect(page.getByTestId("process-options")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("option-kinds").getByRole("button", { name: "Box style" }).click();
  // The starting list, and Pillow added
  await expect(page.getByTestId("option-Crash Lock Bottom")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Add box style" }).click();
  const form = page.getByTestId("process-option-form");
  await form.getByLabel("Name").fill("Pillow");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("option-Pillow")).toBeVisible({ timeout: 30_000 });

  const product = await api.post("/product", { productName: `Pillow carton ${tag}`, category: m.box, client: m.client.id, gsm: 300, size: "125 x 60 x 70", rate: 2.5 });
  await page.goto(`/admin/product/update/${idOf(product)}`);
  await expect(page.getByTestId("product-box-style")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("product-box-style").getByRole("button").first().click();
  await page.locator("[role='menu']:visible").last().getByRole("menuitem", { name: "Pillow" }).first().click();
  await page.getByRole("button", { name: /^Update/ }).first().click();
  await expect.poll(async () => (await api.get(`/product/${idOf(product)}`)).boxStyle, { timeout: 30_000 }).toBe("Pillow");
});
