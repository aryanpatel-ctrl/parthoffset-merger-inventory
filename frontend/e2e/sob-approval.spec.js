/**
 * The SOB's approval with an approval rule, on the SOB's own (old) form (owner 2026-11-10).
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;
const sobOf = async (api, m, tag) => {
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `SB/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 1000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  return idOf(await api.get(`/sales-order-booking/by-order/${idOf(order)}`));
};

test("with an approval rule the SOB waits: reject sends it back with the reason, approve makes V01; board direction is kept", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `${Date.now() % 100000}`;
  const sob = await sobOf(api, m, tag);
  const options = await api.get("/inventory/approval-rules/options");
  expect(options.documentTypes.map((d) => d.type)).toContain("SOB");
  await api.post("/inventory/approval-rules", { docType: "SOB", name: `Engineering ${tag}`, steps: [{ label: "Engineering head", permission: "salesOrderBooking_approve" }] });
  await api.patch(`/sales-order-booking/${sob}`, {
    boardDirection: "along_length", sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", dieCut: "yes", emboss: "no", cutting: "no", folding: "no", foilsFrontSide: "no", foilsBackSide: "no", frontLamination: [], backLamination: [],
    printingFrontSide: { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] }, printingBackSide: { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] },
  });

  await page.goto(`/admin/sales-order-booking/update/${sob}`);
  await expect(page.getByTestId("sob-board-direction").getByRole("button").first()).toContainText("Grain along length");
  const res = await api.patch(`/sales-order-booking/${sob}`, { salesOrderBookingStatus: "complete" });
  expect(res.salesOrderBookingStatus).toBe("pending_approval");

  // On the form: who it waits for; Reject asks its reason and sends it back; approved, it is V01
  await page.goto(`/admin/sales-order-booking/update/${sob}`);
  const approval = page.getByTestId("sob-approval");
  await expect(approval.getByTestId("sob-waiting")).toContainText("Waiting for Engineering head", { timeout: 30_000 });
  await approval.getByRole("button", { name: "Reject" }).click();
  await approval.getByLabel("Reject reason").fill("Grain to check with the die maker");
  await approval.getByRole("button", { name: "Send back" }).click();
  await expect(approval.getByTestId("sob-last-reason")).toContainText("Grain to check with the die maker");
  await expect(approval.getByTestId("sob-waiting")).toHaveCount(0);

  const again = await api.patch(`/sales-order-booking/${sob}`, { salesOrderBookingStatus: "complete" });
  expect(again.salesOrderBookingStatus).toBe("pending_approval");
  await page.reload();
  await expect(approval.getByTestId("sob-waiting")).toBeVisible({ timeout: 30_000 });
  await approval.getByRole("button", { name: "Approve" }).click();
  await expect(approval.getByTestId("sob-revision")).toHaveText("V01");
  await page.reload();
  await expect(page.getByTestId("sob-board-direction").getByRole("button").first()).toContainText("Grain along length", { timeout: 30_000 });
});
