/**
 * Buying through the screens: a direct PO walks its document page (submit → approved → sent), the GRN is
 * entered on the form and sent to Quality Check, where the inspection splits 50 / 10 and it is posted, and every figure the
 * screens show is checked against the backend (PO received, stock row, ledger reconcile).
 */
import { test, expect, pillOf, noticeOf } from "./fixtures";

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

test("PO page → GRN form → QC → post: the screens and the ledger agree", async ({ page, api, seed }) => {
  // A draft PO (the PO form is covered by its own spec); its page is what we drive here
  const po = await api.post("/inventory/purchase-order", { supplier: seed.supplier.id, expectedDeliveryDate: day(5), modeOfTransport: "road", items: [{ itemType: "other", itemName: "Kraft paper", quantity: 100, unit: "Kg", rate: 10 }] });
  const poId = po.data?._id || po._id;
  expect(po.data?.poNumber || po.poNumber).toBeFalsy(); // a draft has no number

  // The notice line under the head (toasts are role=status too, so the notice is found by its own marker)
  const notice = noticeOf(page); const pill = pillOf(page);
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(page.getByRole("heading", { name: "Draft PO" })).toBeVisible();
  await expect(pill).toHaveText("Draft");
  await expect(notice).toContainText("Draft PO (no number yet)");

  // Edit → Send to supplier (no approval step): email / WhatsApp are not set up here, so "I will send it myself";
  // the PO gets its number as it is sent
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Send to supplier…" }).click();
  const dialog = page.getByRole("dialog", { name: /Send the PO to/ });
  await expect(dialog.getByRole("radio", { name: /I will send it myself/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Mark as sent" }).click();
  await expect(dialog).toBeHidden();
  const poNumber = (await api.get(`/inventory/purchase-order/${poId}`)).poNumber;
  expect(poNumber).toMatch(/^PO-\d{4}-\d{4}$/);
  await expect(page.getByRole("heading", { name: poNumber })).toBeVisible();
  await expect(notice).toContainText("Goods can be received against it");
  await expect(pill).toHaveText("To Receive");
  expect((await api.get(`/inventory/purchase-order/${poId}`)).poStatus).toBe("sent_to_vendor");

  // New GRN (owner 2026-11-16): the draft GRN is made at once, with what is still due, and its page opens
  await page.getByRole("button", { name: "New GRN" }).click();
  await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/, { timeout: 15_000 });
  const draftId = page.url().split("/").pop();
  await expect(pill).toHaveText("Draft");
  expect((await api.get(`/inventory/grn/${draftId}`)).items.map((l) => l.receivedQty)).toEqual([100]);
  // New GRN again while that draft is open: the same draft opens (no second GRN)
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await page.getByRole("button", { name: "New GRN" }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/grn/${draftId}$`), { timeout: 15_000 });
  // The GRN's own page is open (the PO page has an Edit too)
  await expect(pill).toHaveText("Draft");
  // Edit: the form on the draft, the received quantity, batch and bin set, saved; then Send to QC on its page
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/grn/edit/${draftId}$`));
  // The page's own info box (a "PO sent" pop-up may still be on screen)
  await expect(page.getByRole("alert").filter({ hasText: poNumber }).first()).toContainText(poNumber);
  const row = page.getByRole("row", { name: /Kraft paper/ });
  await row.getByRole("spinbutton").nth(1).fill("60");       // Received (the first spinbutton is the challan quantity)
  await row.getByRole("textbox", { name: /^Batch/ }).fill("K1");                  // Batch
  // The draft came with the first store bin; changed here to the bin the goods go to
  await row.getByRole("button").last().click();
  await page.getByRole("menuitem", { name: seed.bin.name }).click();
  await page.getByRole("button", { name: "Save Draft" }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/grn/${draftId}$`), { timeout: 15_000 });
  await page.getByRole("button", { name: "Send to QC" }).click();

  // The GRN page: pending QC; its one next step leads to Quality Check (no QC / post buttons on the GRN page)
  await expect(page).toHaveURL(/\/inventory\/grn\/[0-9a-f]{24}$/);
  const grnId = page.url().split("/").pop();
  await expect(pill).toHaveText("Pending QC");
  await expect(page.getByRole("button", { name: /Post to stock|Complete QC/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Open Quality Check" }).click();
  await expect(page).toHaveURL(new RegExp(`/inventory/quality-check/${grnId}$`));

  // QC: 10 rejected for poor surface, the rest accepted
  const qcRow = page.getByRole("row", { name: /Kraft paper/ });
  await qcRow.getByRole("spinbutton", { name: "Rejected Kraft paper" }).fill("10");
  await qcRow.getByRole("combobox", { name: "Rejection reason Kraft paper" }).selectOption("poor_surface");
  await expect(qcRow).toContainText("50");
  await page.getByRole("button", { name: "Complete QC" }).click();

  // Completing QC posts it to stock at once: no separate step
  await expect(pill).toHaveText("Posted");
  await expect(page.getByRole("button", { name: /Post to stock|Reset QC/ })).toHaveCount(0);
  // Posted, with 10 Kg rejected: the only notice is what still waits, their return (ERP deep dive 2026-12-22)
  await expect(notice).toContainText("After QC: 10 Kg to be returned");

  // What the backend holds after the screens' work
  const grn = await api.get(`/inventory/grn/${grnId}`);
  expect(grn.grnStatus).toBe("posted");
  expect(grn.items[0]).toMatchObject({ receivedQty: 60, acceptedQty: 50, rejectedQty: 10, rejectionReasonCode: "poor_surface" });
  const poAfter = await api.get(`/inventory/purchase-order/${poId}`);
  expect(poAfter.poStatus).toBe("partially_received");
  expect(poAfter.items[0]).toMatchObject({ receivedQty: 50, pendingQty: 50 });
  const stock = await api.stock("Kraft paper");
  expect(stock).toMatchObject({ quantity: 50, rate: 10, value: 500 });
  const rec = await api.reconcile();
  expect(rec.mismatches || rec.data?.mismatches || []).toEqual([]);

  // The PO page shows the receipt, the Stock list shows the row, the quarantine holds the 10
  await page.goto(`/admin/inventory/purchase-order/${poId}`);
  await expect(pill).toHaveText("To Receive");
  await expect(notice).toContainText("50 still to come");
  await expect(page.getByRole("row", { name: /Kraft paper/ })).toContainText("50 Kg");
  // Stock Balance: one row per item: 50 usable, item total 60 with 10 in quarantine
  await page.goto("/admin/manufacturing/tracking");
  const itemRow = page.getByRole("row", { name: /Kraft paper/ });
  await expect(itemRow).toHaveCount(1);
  await expect(itemRow).toContainText("50 Kg");
  await expect(itemRow).toContainText("60 Kg");
  await expect(itemRow).toContainText("10 quarantine");
  // The item's page: the store lot (50, usable) and the quarantine lot (10)
  await itemRow.getByRole("button", { name: "Actions" }).click(); // the row's ⋮ menu
  await page.locator(".chakra-popover__content:visible").getByRole("button", { name: "View" }).click();
  await expect(page).toHaveURL(/\/inventory\/stock\/item\//);
  await expect(page.getByRole("row", { name: /50 Kg.*Usable/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /10 Kg.*Quarantine/ })).toBeVisible();
  await page.getByRole("tab", { name: /^Movements/ }).click();
  await expect(page.getByRole("link", { name: grn.grnNumber }).first()).toBeVisible();
  await page.goto("/admin/inventory/quarantine");
  await expect(page.getByText(/Kraft paper/).first()).toBeVisible();
  await expect(page.getByText(/\b10\b/).first()).toBeVisible();
});
