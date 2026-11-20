/**
 * The rate on the SOB is its order's (2026-11-18: a rate typed on the SOB said "saved" and was never kept): changed on
 * the SOB's form it asks the reason (Price Hike…), and is saved on the order; four decimals are kept, never rounded.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;

test("SOB: a changed rate asks its reason and is saved on the order", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `SR/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-SR-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sob = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const before = (await api.get(`/order-received/${idOf(order)}`)).rate;
  // A filled SOB (its process chosen), as one waiting for its rate
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", boardDirection: "along_length", artWork: "new", dieCut: "yes", emboss: "no", cutting: "no", folding: "no", foilsFrontSide: "no", foilsBackSide: "no", frontLamination: [], backLamination: [],
    printingFrontSide: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] }, printingBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
  });

  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  const rate = page.getByPlaceholder("Enter Rate");
  await expect(rate).toHaveValue(String(before.toFixed(2)), { timeout: 30_000 });
  await rate.fill("3.1875");
  // Changed: the reason is asked, and where it is saved
  const reason = page.getByLabel("Reason for the rate change");
  await expect(reason).toBeVisible();
  await expect(page.getByText(`Saved on the order (was ₹${before})`)).toBeVisible();
  await reason.selectOption("Price Hike");
  await page.getByRole("button", { name: /^Update Sales Order Booking/ }).click();
  await expect.poll(async () => (await api.get(`/order-received/${idOf(order)}`)).rate, { timeout: 30_000 }).toBe(3.1875);
  // Opened again (once the form has gone back): four decimals as saved, no reason asked
  await page.waitForURL((u) => !String(u).includes("/update/"), { timeout: 30_000 });
  await page.goto(`/admin/sales-order-booking/update/${idOf(sob)}`);
  await expect(page.getByPlaceholder("Enter Rate")).toHaveValue("3.1875", { timeout: 30_000 });
  await expect(page.getByLabel("Reason for the rate change")).toHaveCount(0);
});
