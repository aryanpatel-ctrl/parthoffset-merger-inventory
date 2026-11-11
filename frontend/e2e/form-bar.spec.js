/**
 * The Order form's Save bar (owner 2026-11-10: forms behave as an ERP form; the Order keeps the new screens, the SOB,
 * ArtWork, Job Sheet and Job Card their old ones, owner 2026-11-10): a refused Save lists its problems and puts the cursor
 * on the first one; leaving with edits asks "Discard changes?" (Keep editing stays, Discard leaves); a Save goes to the
 * Order's page without asking.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;
const newOrder = async (api, m, tag) => {
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `FB/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `FB-${tag}`,
  });
  return Array.isArray(created) ? created[0] : created;
};

test("a refused Save says what to fix and goes there; leaving with edits asks; a Save goes to the page unasked", async ({ page, api, seed }) => {
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, await seed.seedOrderMasters(), tag);
  const view = `/admin/order-received/view/${idOf(order)}`;
  const form = `/admin/order-received/update/${idOf(order)}`;
  // Into the form from the Order's page, as a user does, so Back stays in the app
  await page.goto(view);
  // A pending Order: Edit beside Complete order
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${form}$`));
  const bar = page.getByTestId("form-bar");
  const po = page.getByPlaceholder("Enter P.O. NO");
  await expect(po).toHaveValue(`FB/${tag}`, { timeout: 30_000 });

  // Nothing changed: no "Unsaved changes" (the Order form fills in its own values after it opens; those are not edits)
  await expect(bar).not.toContainText("Unsaved changes");

  // A refused Save: the problem listed, the cursor on its field
  await po.fill("");
  await expect(bar).toContainText("Unsaved changes");
  await bar.getByRole("button", { name: "Save", exact: true }).click();
  await expect(bar.getByRole("alert")).toContainText(/problems? to fix/);
  await expect(bar.getByRole("alert")).toContainText("PO No is required.");
  await expect(po).toBeFocused();

  // Leaving with edits asks; Keep editing stays on the form
  await page.goBack();
  const ask = page.getByRole("alertdialog");
  await expect(ask).toContainText("Discard changes?");
  await ask.getByRole("button", { name: "Keep editing" }).click();
  await expect(page).toHaveURL(new RegExp(`${form}$`));
  await expect(po).toBeVisible();

  // Discard leaves
  await page.goBack();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  await expect(page).toHaveURL(new RegExp(`${view}$`));

  // A Save (Ctrl+S) goes to the Order's page without asking
  await page.goto(form);
  await expect(po).toHaveValue(`FB/${tag}`, { timeout: 30_000 });
  await po.fill(`FB/${tag}-2`);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page).toHaveURL(new RegExp(`${view}$`), { timeout: 30_000 });
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
});
