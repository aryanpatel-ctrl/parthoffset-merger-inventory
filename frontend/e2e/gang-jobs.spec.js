/**
 * Gang Jobs (final flow step 7), every control of the list and its page, in the old screens' look (owner 2026-11-10). A complete Job Sheet of two products is offered
 * on the list; a Gang Job is made from it and opens on its page, its seven checks and streams shown; a Fail keeps Send for
 * approval off; the sheet fixed, it goes. With an approval rule it waits: Take back, Send back with a reason, Approve; the
 * list's tabs follow it. Approved, its page makes its Job Cards. Cancel asks its reason, and Keep it steps back.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => String(d?.data?._id || d?._id || d);
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data || r?.rows || []);
const front = { colors: { c: true, m: true, y: true, k: true, pantone: false }, pantoneInkCodes: [] };
const back = { colors: { c: false, m: false, y: false, k: false, pantone: false }, pantoneInkCodes: [] };

/** The imposed sheet: four process colours on 25 % of the page each, no spot */
const stream = "1 0 0 0 k 0 0 250 1000 re f 0 1 0 0 k 250 0 250 1000 re f 0 0 1 0 k 500 0 250 1000 re f 0 0 0 1 k 750 0 250 1000 re f";
const sheetPdf = () => Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 1000 1000]/Contents 4 0 R/Resources<<>>>>endobj
4 0 obj<</Length ${stream.length}>>stream
${stream}
endstream
endobj
trailer<</Root 1 0 R>>
%%EOF
`);

const toArtWork = async (api, m, tag) => {
  const created = await api.post("/order-received", {
    date: new Date(Date.now() - 60e3).toISOString(), orderMode: m.email, client: m.client.id, products: [m.product.id], category: m.box, paperType: m.artCard, poNo: `MPPL/PO/${tag}`,
    poDate: new Date(Date.now() - 864e5).toISOString(), gsm: 300, totalQuantity: 4000, deliveryAt: "office", deliveryAtAddress: "Mehta Pharma, Ahmedabad", isBatchRequired: "false", artWorkNumber: `AW-${tag}`,
  });
  const order = Array.isArray(created) ? created[0] : created;
  await api.patch(`/order-received/${idOf(order)}`, { orderReceivedStatus: "complete" });
  const sobRes = await api.get(`/sales-order-booking/by-order/${idOf(order)}`);
  const sob = rowsOf(sobRes)[0] || sobRes;
  await api.patch(`/sales-order-booking/${idOf(sob)}`, {
    sizeInMm: "125x60x70", boxStyle: "Crash Lock Bottom", artWork: "new", processSide: "front", printingFrontSide: front, printingBackSide: back, frontLamination: [], backLamination: [], foilsFrontSide: "no", foilsBackSide: "no",
    dieCut: "yes", emboss: "no", cutting: "yes", folding: "yes", pesting: "Side+Bottom", salesOrderBookingStatus: "complete",
  });
  const awRes = await api.get(`/art-work/by-sob/${idOf(sob)}`);
  const artWork = rowsOf(awRes)[0] || awRes;
  await api.patch(`/art-work/${idOf(artWork)}`, {
    nvz: ["No"], artworkImage: "https://res.cloudinary.com/demo/image/upload/final-artwork.jpg", artWorkStatus: "complete", sendForApproval: { status: "no" }, correctionInformation: { correctionRequire: "no", markAsFinalRevision: true },
  });
  return { sob, artWork, tag };
};

test("an approved Gang Job makes one print run and a Job Card for each product, shown on the print run's page", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `PC${Date.now() % 100000}`;
  const a = await toArtWork(api, m, `${t}A`);
  const b = await toArtWork(api, m, `${t}B`);
  await api.post("/machine", { machineName: `Komori ${t}`, machineType: "Printing Machine" });
  const sheet = await api.post("/job-sheet-preparation", {
    jobCardNo: `S-${t}`, category: m.box, paperType: m.artCard, artWork: [a, b].map((r) => idOf(r.artWork)), jobPaperSize: "23x36", quality: "Art Card", mill: "ITC", wastage: 100, machineName: `Komori ${t}`,
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg",
    artWorkDetails: [a, b].map((r) => ({ artWorkId: idOf(r.artWork), ups: 2, productionQty: 4000, gsm: 300, separatedWidthIn: 11, separatedLengthIn: 18, separatedSheetsPerParent: 1, piecesPerPack: 250 })),
  });
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const kept = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/job-sheet-preparation/"), { timeout: 60000 });
  await page.locator("#front").setInputFiles({ name: "imposed.pdf", mimeType: "application/pdf", buffer: sheetPdf() });
  expect((await kept).ok()).toBe(true);
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });
  const gang = await api.post("/gang-jobs", { jobSheetId: idOf(sheet) });
  const sent = await api.post(`/gang-jobs/${idOf(gang)}/submit`, {});
  if (sent.status !== "approved") await api.post(`/gang-jobs/${idOf(gang)}/decide`, { decision: "approve" });

  // Approved: its page says to make its Job Cards, and makes them
  await page.goto(`/admin/gang-jobs/view/${idOf(gang)}`);
  await expect(page.getByTestId("gang-state")).toHaveText("Approved");
  await expect(page.getByText("Approved: make its Job Cards")).toBeVisible();
  await page.getByRole("button", { name: "Make Job Cards" }).click();
  await expect(page).toHaveURL(/\/admin\/manufacturing\/jobs\/[0-9a-f]{24}/, { timeout: 30_000 });
  const card = page.url().split("/jobs/")[1].split("?")[0];

  // The print run's page: its product cards and its calculation, each on its tab
  await page.goto(`/admin/manufacturing/jobs/${card}?tab=products`);
  const panel = page.getByTestId("product-cards");
  await expect(panel).toContainText(`shared print run of GJ-S-${t}`);
  await expect(page.getByTestId("plan-blocks")).toContainText("no active routing");
  await expect(panel.getByTestId(`card-JC-S-${t}-1`)).toContainText("Open");
  await expect(panel.getByTestId(`card-JC-S-${t}-1`)).toContainText("250");
  await expect(panel.getByTestId(`card-JC-S-${t}-2`)).toContainText("11 × 18, 1 from a printed sheet");

  // The job calculation: frozen with what it came from, paper and ink counted once
  await page.getByRole("tab", { name: "Calculation" }).click();
  await expect(page.getByTestId("calculation-revision")).toContainText("Revision 1");
  await expect(page.getByTestId("job-calculation")).toContainText("Imposed PDF: front imposed.pdf");
  await expect(page.getByTestId("calculation-shared")).toContainText("Parent-sheet calculator");
  // No routing at this plant: its steps aren't planned, so it stands for review. No process inks set: said as a note
  // (owner 2026-11-04: missing ink is said, it stops nothing)
  await expect(page.getByTestId("calculation-state")).toHaveText("Needs review");
  await expect(page.getByTestId("calculation-unanswered")).toContainText("no active routing");
  await expect(page.getByTestId("calculation-notes")).toContainText("no ink could be worked out");
  await expect(page.getByTestId("calculation-shares")).toContainText("50%");

  // Its material, as the old job page shows it, on its first tab
  await page.getByRole("tab", { name: "Flow" }).click();
  await expect(page.getByTestId("job-materials")).toBeVisible();

  // The list: under Job Cards made, its print run a link; its page names the product cards
  await page.goto("/admin/gang-jobs");
  await page.getByLabel("Gang Job status").selectOption("card_made");
  await page.getByPlaceholder("Search").fill(`S-${t}`);
  const row = page.locator("tbody tr").filter({ has: page.getByTestId(`gang-GJ-S-${t}`) });
  await expect(row).toContainText("Approved", { timeout: 30_000 });
  // Its Job Sheet and its print run, both links
  await expect(row.getByRole("link", { name: `S-${t}`, exact: true })).toHaveCount(2);
  // The old list: View is in the row's Actions menu
  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content").getByRole("button", { name: "View" }).click();
  await expect(page.getByTestId("gang-cards")).toContainText(`Job Cards: JC-S-${t}-1, JC-S-${t}-2`);
  await expect(page.getByRole("button", { name: `Open S-${t}`, exact: true })).toBeVisible();
});

test("made from a complete sheet, its checks and streams shown; a Fail stops it; approved through a rule; cancelled with a reason", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const t = `GJ${Date.now() % 100000}`;
  const a = await toArtWork(api, m, `${t}A`);
  const b = await toArtWork(api, m, `${t}B`);
  const details = (cut) => [a, b].map((r) => ({ artWorkId: idOf(r.artWork), ups: 2, productionQty: 4000, gsm: 300, ...cut }));
  const sheet = await api.post("/job-sheet-preparation", {
    jobCardNo: `S-${t}`, category: m.box, paperType: m.artCard, artWork: [a, b].map((r) => idOf(r.artWork)), jobPaperSize: "23x36", quality: "Art Card", mill: "ITC", wastage: 100,
    frontImage: "https://res.cloudinary.com/demo/image/upload/job-sheet-front.jpg", artWorkDetails: details({}),
  });
  await page.goto(`/admin/job-sheet-preparation/update/${idOf(sheet)}`);
  const kept = page.waitForResponse((r) => r.request().method() === "PUT" && r.url().includes("/job-sheet-preparation/"), { timeout: 60000 });
  await page.locator("#front").setInputFiles({ name: "imposed.pdf", mimeType: "application/pdf", buffer: sheetPdf() });
  expect((await kept).ok()).toBe(true);
  await expect(page.getByTestId("ink-calculator")).toBeVisible({ timeout: 60000 });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });

  await page.goto("/admin/dashboard");
  await page.getByText("Job Card", { exact: true }).first().click();
  await page.getByText("Gang Jobs", { exact: true }).first().click();
  await page.getByTestId(`to-make-S-${t}`).getByRole("button", { name: "Make Gang Job" }).click();
  await expect(page).toHaveURL(/\/admin\/gang-jobs\/view\//);

  // The checks: this sheet has no press and no separated sizes, said first, and Send stays off
  await expect(page.getByTestId("gang-state")).toHaveText("Draft");
  await expect(page.getByTestId("gang-doc")).toContainText(`Gang Job GJ-S-${t}`);
  await expect(page.getByTestId("gang-checks").locator('[data-testid^="check-"]')).toHaveCount(7);
  await expect(page.getByTestId("check-press")).toContainText("No press is chosen");
  await expect(page.getByTestId("check-separation")).toContainText("no separated sheet size");
  await expect(page.getByText(/checks? fails?, so it can't go for approval/)).toBeVisible();
  await expect(page.getByTestId("gang-streams")).toContainText("Printing → Gang separation");
  await expect(page.getByText("Imposed PDF: front imposed.pdf")).toBeVisible();
  await expect(page.getByRole("button", { name: "Send for Approval" })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel Gang Job" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Draft");

  // Its Job Sheet opens from it, in the old Job Sheet form (read only), and Back returns
  const gangUrl = page.url();
  await page.getByTestId("gang-facts").getByRole("link", { name: `S-${t}` }).click();
  await expect(page).toHaveURL(/\/admin\/job-sheet-preparation\/view\//);
  await page.goBack();
  await expect(page).toHaveURL(gangUrl);

  // Fixed on the sheet, with an approval rule set
  const machine = await api.post("/machine", { machineName: `Komori ${t}`, machineType: "Printing Machine" });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { jobSheetStatus: "pending", reason: "Separated sheet size to fix" });
  await api.patch(`/job-sheet-preparation/${idOf(sheet)}`, { machineName: machine.machineName || `Komori ${t}`, artWorkDetails: details({ separatedWidthIn: 11, separatedLengthIn: 18, separatedSheetsPerParent: 1 }), jobSheetStatus: "complete", withoutPdfReason: "No imposed PDF in this test" });
  await api.post("/inventory/approval-rules", { docType: "GJ", name: `Planning head ${t}`, steps: [{ label: "Planning head", permission: "gangJob_approve" }] });
  await page.reload();
  await expect(page.getByTestId("check-press")).not.toContainText("Fails");
  await page.getByRole("button", { name: "Send for Approval" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Waiting for approval");
  await expect(page.getByText(/Waiting for your decision \(Planning head\)/)).toBeVisible();

  // The list: under Waiting for approval
  await page.goto("/admin/gang-jobs");
  await page.getByLabel("Gang Job status").selectOption("pending_approval");
  await page.getByPlaceholder("Search").fill(`S-${t}`);
  const row = page.locator("tbody tr").filter({ has: page.getByTestId(`gang-GJ-S-${t}`) });
  await expect(row).toContainText("Waiting for Approval", { timeout: 30_000 });
  // The old list: View is in the row's Actions menu
  await row.getByRole("button", { name: "Actions" }).click();
  await page.locator(".chakra-popover__content").getByRole("button", { name: "View" }).click();

  await page.getByRole("button", { name: "Take Back" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Draft");
  await page.getByRole("button", { name: "Send for Approval" }).click();
  await page.getByRole("button", { name: "Send Back" }).click();
  await page.getByRole("alertdialog").getByLabel("Reason").fill("Press is booked this week");
  await page.getByRole("alertdialog").getByRole("button", { name: "Send back" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Draft");
  await page.getByRole("button", { name: "Send for Approval" }).click();
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Approved");
  await expect(page.getByRole("button", { name: "Make Job Cards" })).toBeVisible();

  await page.getByRole("button", { name: "Cancel Gang Job" }).click();
  await page.getByRole("alertdialog").getByLabel("Reason").fill("Printed apart");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel it" }).click();
  await expect(page.getByTestId("gang-state")).toHaveText("Cancelled");
  await expect(page.getByText("Cancelled: Printed apart")).toBeVisible();
});
