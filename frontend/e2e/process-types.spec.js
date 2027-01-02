/**
 * A process of the factory's own (owner 2026-11-17), added on the one Process Master (2026-11-19). A built-in one takes the
 * factory's name and may go off the list (2026-11-26), except the ones the flow needs (printing);
 * the factory adds its own (a name, where it runs, per side; what it needs is on the Process Master), and a SOB ticks it under Other
 * processes, kept when saved. Made inactive, it leaves the Active tab.
 */
import { test, expect, deactivate } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;

test("Process Master (one page, owner 2026-11-19): a built-in process renamed and taken off the list and back (2026-11-26), printing stays; one of the factory's own added there, ticked on a SOB and kept; made inactive, it leaves the Active tab", async ({ page, api, seed }) => {
  const tag = `${Date.now() % 100000}`;
  const name = `Window patching ${tag}`;
  // The old Process Types address opens the Process Master
  await page.goto("/admin/process-types");
  await expect(page).toHaveURL(/\/admin\/process-master$/);
  // A built-in one the flow needs (printing): no Deactivate
  await page.getByPlaceholder("Search", { exact: true }).fill("Printing");
  await expect(page.getByTestId("process-printing")).toContainText("Built in", { timeout: 30_000 });
  await expect(page.getByTestId("process-printing").getByRole("button", { name: "Deactivate" })).toHaveCount(0);
  // Another built-in one (owner 2026-11-26): the factory's name for it, blank gives the platform's back; off the list and back
  await page.getByPlaceholder("Search", { exact: true }).fill("Pasting");
  const pasting = page.getByTestId("process-pasting");
  await expect(pasting).toContainText("Built in", { timeout: 30_000 });
  await pasting.getByRole("button", { name: "Edit Pasting" }).click();
  const form = page.getByTestId("process-form-pasting");
  await form.getByLabel("Name").fill(`Gluing ${tag}`);
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  await page.getByPlaceholder("Search", { exact: true }).fill(`Gluing ${tag}`);
  await expect(pasting).toContainText(`Gluing ${tag}`, { timeout: 30_000 });
  await deactivate(page, pasting.getByRole("button", { name: "Deactivate" }));
  await expect(pasting).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId("process-tabs").getByRole("button", { name: /^Inactive/ }).click();
  await pasting.getByRole("button", { name: "Activate" }).click();
  await expect(pasting).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId("process-tabs").getByRole("button", { name: /^Active/ }).click();
  await pasting.getByRole("button", { name: `Edit Gluing ${tag}` }).click();
  await expect(form.getByText("Built in as Pasting.")).toBeVisible();
  await form.getByLabel("Name").fill("");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toBeHidden({ timeout: 30_000 });
  await page.getByPlaceholder("Search", { exact: true }).fill("Pasting");
  await expect(pasting).toContainText("Pasting", { timeout: 30_000 });
  await page.getByPlaceholder("Search", { exact: true }).fill("");
  // Add one of the factory's own: its form opens next
  await page.getByRole("button", { name: "Add process" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a process" });
  await dialog.getByLabel("Name").fill(name);
  // On the pieces (the default): not per side
  await expect(dialog.getByRole("checkbox", { name: /each printed side/ })).toBeDisabled();
  await dialog.getByRole("button", { name: "Add" }).click();
  await expect(dialog).toBeHidden();
  const own = page.locator('[data-testid^="process-form-window_patching"]');
  await expect(own).toBeVisible({ timeout: 30_000 });
  await own.getByRole("button", { name: "Cancel" }).click();
  await page.getByPlaceholder("Search", { exact: true }).fill(tag);
  const row = page.getByRole("row", { name: new RegExp(name) });
  await expect(row).toContainText("On the pieces", { timeout: 30_000 });
  await expect(row).toContainText("Own");
  const made = (await api.get("/inventory/process-types")).find((t) => t.label === name);
  expect(made).toMatchObject({ stage: "piece", perSide: false, usesMaterial: false, builtIn: false, status: 1 });

  // A SOB ticks it under Other processes; saved, it is kept
  const m = await seed.seedOrderMasters();
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `PT/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-PT-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobId = idOf(await api.get(`/sales-order-booking/by-order/${idOf(order)}`));
  // The SOB's own fields filled first (a Box asks its style and grain), as the SOB approval test does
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
  const others = proc.getByTestId("sob-other-processes");
  await expect(others).toContainText(name, { timeout: 30_000 });
  await others.getByText(name).click();
  await expect(others.getByRole("checkbox", { name })).toBeChecked();
  await proc.getByRole("button", { name: "Save" }).click();
  await expect(proc).toBeHidden();
  await page.getByRole("button", { name: "Update Sales Order Booking" }).click();
  await expect.poll(async () => (await api.get(`/sales-order-booking/${sobId}`)).otherOperations, { timeout: 30_000 }).toEqual([made.code]);

  // Made inactive: off the Active tab, on the Inactive one
  await page.goto("/admin/process-master");
  await page.getByPlaceholder("Search", { exact: true }).fill(tag);
  await deactivate(page, page.getByRole("row", { name: new RegExp(name) }).getByRole("button", { name: "Deactivate" }));
  await expect(page.getByRole("row", { name: new RegExp(name) })).toHaveCount(0, { timeout: 30_000 });
  await page.getByTestId("process-tabs").getByRole("button", { name: /^Inactive/ }).click();
  await expect(page.getByRole("row", { name: new RegExp(name) })).toBeVisible({ timeout: 30_000 });
});

test("whose reusable waste a Make Ready may use (owner 2027-01-01): chosen under its tick on the Process Master, kept when saved", async ({ page }) => {
  await page.goto("/admin/process-master");
  await page.getByPlaceholder("Search", { exact: true }).fill("Die");
  const row = page.getByTestId("process-die_cut");
  const open = async () => { await row.getByRole("button", { name: /^Edit/ }).click({ timeout: 30_000 }); };
  const form = page.getByTestId("process-form-die_cut");
  const scope = form.getByTestId("process-reusable-scope");
  const save = async () => { await form.getByRole("button", { name: "Save" }).click(); await expect(form).toBeHidden({ timeout: 30_000 }); };
  await open();
  await expect(scope).toHaveValue("product");
  await scope.selectOption("job");
  await save();
  await open();
  await expect(scope).toHaveValue("job");
  await scope.selectOption("product");
  await save();
});
