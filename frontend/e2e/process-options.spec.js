/**
 * The order form's choices from the masters (owner 2026-11-21: "all the thing from the master, not anything hard
 * coded"). A lamination added on Master › Process Options (Pearl, the one a friend's order was refused for) is offered
 * on the SOB's Process Selection and saved; one limited to another category is not offered; an emboss type is saved
 * and read back; the pesting offered is the master's. A category's layout is its Process form, never its name.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;

test("Process Options: Pearl added on the master is offered on a Box order and saved; a lamination for another category is not offered; the emboss type is kept", async ({ page, api, seed }) => {
  const tag = `${Date.now() % 100000}`;
  const m = await seed.seedOrderMasters();
  const other = await api.post("/category", { name: `Leaflet E2E ${tag}`, allowedPaperTypes: [m.artCard], processForm: "leaflet" });

  // Master › Process Options: Pearl added as a lamination; Velvet only for the other category; Brand Name an emboss type
  await page.goto("/admin/process-options");
  await expect(page.getByTestId("process-options")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Add lamination" }).click();
  let form = page.getByTestId("process-option-form");
  await form.getByLabel("Name").fill("Pearl");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("option-Pearl")).toContainText("Every category", { timeout: 30_000 });
  await api.post("/lamination", { name: `Velvet ${tag}`, categoryIds: [idOf(other)] });
  await page.getByTestId("option-kinds").getByRole("button", { name: "Emboss type" }).click();
  await page.getByRole("button", { name: "Add emboss type" }).click();
  form = page.getByTestId("process-option-form");
  await form.getByLabel("Name").fill("Brand Name");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("option-Brand Name")).toBeVisible({ timeout: 30_000 });

  // A Box order's SOB: the Process Selection offers the masters' options for a box
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `PO/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-PO-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobId = idOf(await api.get(`/sales-order-booking/by-order/${idOf(order)}`));
  await api.patch(`/sales-order-booking/${sobId}`, {
    boardDirection: "along_length", sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", dieCut: "yes", emboss: "no", cutting: "no", folding: "no", foilsFrontSide: "no", foilsBackSide: "no", frontLamination: [], backLamination: [],
    printingFrontSide: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] }, printingBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
  });
  await page.goto(`/admin/sales-order-booking/update/${sobId}`);
  await page.getByRole("button", { name: "Process Selection" }).click();
  const side = page.getByRole("dialog", { name: "Select Process Side" });
  await side.locator("xpath=.//p[normalize-space(.)='Front Process']/preceding-sibling::label[1]").click();
  await side.getByRole("button", { name: "Continue" }).click();
  const proc = page.getByRole("dialog", { name: "Process Selection" });
  await expect(proc.getByTestId("lam-Pearl")).toBeVisible({ timeout: 30_000 });
  await expect(proc.getByTestId("lam-Gloss Thermal")).toBeVisible();
  // Not offered: the lamination of another category, and the names the code used to list (only the master's are)
  await expect(proc.getByTestId(`lam-Velvet ${tag}`)).toHaveCount(0);
  await expect(proc.getByTestId("lam-3D Transparent")).toHaveCount(0);
  // Ticked by their visible boxes (the dialog scrolls), each seen ticked
  const tick = async (testId) => {
    const row = proc.getByTestId(testId);
    await row.scrollIntoViewIfNeeded();
    await row.locator("label.chakra-checkbox").first().click();
    await expect(row.getByRole("checkbox").first()).toBeChecked();
  };
  await tick("lam-Pearl");
  await tick("pesting-Side+Bottom");
  await tick("emboss-Brand Name");
  await proc.getByRole("button", { name: "Save" }).click();
  await expect(proc).toBeHidden();
  await page.getByRole("button", { name: "Update Sales Order Booking" }).click();
  // Saved (the friend's order was refused here): Pearl, the pesting and the emboss type, read back by name
  await expect.poll(async () => (await api.get(`/sales-order-booking/${sobId}`)).frontLamination, { timeout: 30_000 }).toEqual(["Pearl"]);
  const saved = await api.get(`/sales-order-booking/${sobId}`);
  expect([saved.pesting, saved.emboss]).toEqual(["Side+Bottom", "Brand Name"]);
});
