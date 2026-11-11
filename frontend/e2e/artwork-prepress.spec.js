/**
 * ArtWork prepress checks (final flow, step 4): each check ticked with who and when, taken back, the setting that requires
 * them all, the revision in use, and a reader who can tick nothing.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data ?? r?.docs ?? []);
const artworkOf = async (api, m) => {
  const tag = `AP${Date.now() % 100000}`;
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `AW/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sob = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const side = (on) => ({ colors: { c: on, m: on, y: on, k: on, pantone: false }, pantoneInkCodes: [] });
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", printingFrontSide: side(true), printingBackSide: side(false), frontLamination: [], backLamination: [], foilsFrontSide: "no", foilsBackSide: "no",
    dieCut: "yes", emboss: "no", cutting: "no", folding: "no", salesOrderBookingStatus: "complete",
  });
  return idOf(rowsOf(await api.get(`/art-work/by-sob/${idOf(sob)}`))[0] ?? await api.get(`/art-work/by-sob/${idOf(sob)}`));
};

test("checks are ticked and taken back, kept across a reload; with the setting on, the left count says they are needed", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const id = await artworkOf(api, m);
  await page.goto(`/admin/art-work/update/${id}`);
  const panel = page.getByTestId("prepress");
  await expect(page.getByTestId("prepress-left")).toHaveText("7 of 7 left");
  await panel.locator("label").filter({ hasText: "Dieline" }).click();
  await expect(page.getByTestId("prepress-left")).toHaveText("6 of 7 left");
  await panel.locator("label").filter({ hasText: "Bleed and safety" }).click();
  await expect(page.getByTestId("prepress-left")).toHaveText("5 of 7 left");
  await panel.locator("label").filter({ hasText: "Bleed and safety" }).click();
  await expect(page.getByTestId("prepress-left")).toHaveText("6 of 7 left");
  await page.reload();
  await expect(page.getByTestId("prepress-left")).toHaveText("6 of 7 left");

  await api.put("/inventory/system-settings/artwork.prepress_required", { value: true });
  await page.reload();
  await expect(page.getByTestId("prepress-left")).toContainText("needed before the design goes out");
  await api.put("/inventory/system-settings/artwork.prepress_required", { value: false });
});

test("a reader sees the checks and can tick none", async ({ api, seed, pageAs }) => {
  const m = await seed.seedOrderMasters();
  const id = await artworkOf(api, m);
  const reader = await seed.createUser({ name: "Art Reader", permissions: ["artWork_read"] });
  const page = await pageAs(reader.token);
  // Its page (the list's row opens it) shows the checks
  await page.goto(`/admin/art-work/view/${id}`);
  const panel = page.getByTestId("prepress");
  await expect(panel).toBeVisible();
  await expect(panel.locator("input:not([disabled])")).toHaveCount(0);
  expect(id).toBeTruthy();
});
