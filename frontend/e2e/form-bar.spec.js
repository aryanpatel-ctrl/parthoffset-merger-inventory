/**
 * The Order form's buttons (owner 2026-11-22: the Order Received form as the Sales Order Booking and ArtWork forms): a
 * refused Update Order says what is wrong under the field itself, a saved change goes to the Order's page, and Cancel
 * goes back to the list.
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

test("a refused Update says why under the field; Cancel goes to the list; a saved change goes on", async ({ page, api, seed }) => {
  const tag = `${Date.now() % 100000}`;
  const order = await newOrder(api, await seed.seedOrderMasters(), tag);
  const view = `/admin/order-received/view/${idOf(order)}`;
  const form = `/admin/order-received/update/${idOf(order)}`;
  await page.goto(form);
  const po = page.getByPlaceholder("Enter P.O. NO");
  const update = page.getByRole("button", { name: "Update Order" });
  await expect(po).toHaveValue(`FB/${tag}`, { timeout: 30_000 });

  // A refused Update: the problem under its field
  await po.fill("");
  await expect(update).toBeEnabled();
  await update.click();
  await expect(page.getByText("PO No is required.")).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${form}$`));

  // A saved change goes to the Order's page
  await po.fill(`FB/${tag}-2`);
  await update.click();
  await expect(page).toHaveURL(new RegExp(`${view}$`), { timeout: 30_000 });

  // Cancel leaves the form for the list
  await page.goto(form);
  await expect(po).toHaveValue(`FB/${tag}-2`, { timeout: 30_000 });
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/order-received$/);
});
