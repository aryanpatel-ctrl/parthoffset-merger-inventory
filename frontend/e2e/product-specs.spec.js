/**
 * A product's usual specs (owner 2026-11-17): box style, grain and usual UPS on the Product form, kept when saved;
 * the Job Sheet's artwork reads the usual UPS (its row starts with it).
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;

test("Product: box style, grain and usual UPS set on its form and kept; its artwork brings the usual UPS to the Job Sheet", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag0 = `${Date.now() % 100000}`;
  // A product made as the screens make one (its code from the code pattern)
  const madeProduct = await api.post("/product", { productName: `Spec carton ${tag0}`, category: m.box, client: m.client.id, gsm: 300, size: "125 x 60 x 70", rate: 2.5 });
  const productId = idOf(madeProduct);
  await page.goto(`/admin/product/update/${productId}`);
  const pick = async (testId, option) => {
    await page.getByTestId(testId).getByRole("button").first().click();
    await page.locator("[role='menu']:visible").last().getByRole("menuitem", { name: option }).first().click();
  };
  await expect(page.getByTestId("product-box-style")).toBeVisible({ timeout: 30_000 });
  await pick("product-box-style", "Crash Lock Bottom");
  await pick("product-grain", "Grain along length");
  await page.getByLabel("Usual UPS").fill("8");
  await page.getByRole("button", { name: /^Update/ }).first().click();
  await expect.poll(async () => {
    const p = await api.get(`/product/${productId}`);
    return [p.boxStyle, p.boardDirection, p.ups];
  }, { timeout: 30_000 }).toEqual(["Crash Lock Bottom", "along_length", 8]);
  // Read back on the form
  await expect(page).not.toHaveURL(/\/update\//, { timeout: 30_000 });
  await page.goto(`/admin/product/update/${productId}`);
  await expect(page.getByLabel("Usual UPS")).toHaveValue("8", { timeout: 30_000 });
  await expect(page.getByTestId("product-box-style")).toContainText("Crash Lock Bottom");

  // An order of it: its SOB starts with the style and grain; its artwork carries the usual UPS
  const tag = `${Date.now() % 100000}`;
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [productId], category: m.box, paperType: m.artCard, poNo: `PS/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-PS-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sob = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  expect([sob.boxStyle, sob.boardDirection]).toEqual(["Crash Lock Bottom", "along_length"]);
  // Completed, its ArtWork is made: read as the Job Sheet reads it (by its id), it carries the usual UPS
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", artWork: "new", dieCut: "yes", emboss: "no", cutting: "no", folding: "no", foilsFrontSide: "no", foilsBackSide: "no", frontLamination: [], backLamination: [],
    printingFrontSide: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] }, printingBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
  });
  await api.patch(`/sales-order-booking/${idOf(sob)}`, { salesOrderBookingStatus: "complete" });
  const aw = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const awId = idOf(Array.isArray(aw) ? aw[0] : aw);
  const read = await api.get(`/art-work?filter=${encodeURIComponent(JSON.stringify({ _id: { $in: [awId] } }))}`);
  expect((read.data ?? read)[0].ups).toBe(8);
});
