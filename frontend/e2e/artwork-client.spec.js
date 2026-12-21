/**
 * The client's approval page (owner 2026-11-09: clarity, action-oriented): the design first, the job's details folded;
 * the decision reads Approve the design, Ask for changes, Reject the design, in that order; the markup tools only once
 * changes are asked; the button says the choice. Approved, the ArtWork is approved.
 */
import { test, expect } from "./fixtures";

const idOf = (x) => x?._id ?? x?.id;
const rowsOf = (r) => (Array.isArray(r) ? r : r?.data ?? r?.docs ?? []);

test("the client sees the design and three plain choices, the tools only to ask for changes, and approves", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `CL${Date.now() % 100000}`;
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
  const aw = rowsOf(await api.get(`/art-work/by-sob/${idOf(sob)}`))[0] ?? await api.get(`/art-work/by-sob/${idOf(sob)}`);
  await api.patch(`/art-work/${idOf(aw)}`, { nvz: ["Batch No"] });
  const sent = await api.post(`/art-work/${idOf(aw)}/send-link`, { googleDriveLinks: ["https://drive.google.com/file/d/1AbCdEfGh/view"], email: "patelaryan2707+client-page@gmail.com" });

  await page.goto(sent.approvalLink);
  // The job's details are folded: the design and the decision first
  const toggle = page.getByTestId("job-details-toggle");
  await expect(toggle).toHaveText("Job details ▾", { timeout: 30_000 });
  await expect(page.getByText("COMMON PROCESS")).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveText("Hide job details ▴");
  await toggle.click();

  // Three plain choices, approving first; the tools hidden until changes are asked
  // (the page keeps a second layout for small screens: only what is shown counts)
  await expect(page.locator('text="Your decision" >> visible=true')).toHaveCount(1);
  const choices = page.locator('label:has(input[name="approval"]) >> visible=true');
  await expect(choices).toHaveCount(3);
  await expect(choices.nth(0)).toContainText("Approve the design");
  await expect(choices.nth(1)).toContainText("Ask for changes");
  await expect(choices.nth(2)).toContainText("Reject the design");
  await expect(page.getByTestId("markup-tools")).toBeHidden();
  await choices.nth(1).click();
  await expect(page.getByTestId("markup-tools")).toBeVisible();
  await expect(page.locator('text=/Mark the design with the pen and shapes at the top/ >> visible=true')).toHaveCount(1);

  // Approve: the button says it; signed, the ArtWork is approved
  await choices.nth(0).click();
  await expect(page.getByTestId("markup-tools")).toBeHidden();
  await page.locator('input[placeholder="John Doe"] >> visible=true').fill("Ravi Mehta");
  await page.locator('button:has-text("Approve the design") >> visible=true').click();
  await expect(page.getByText("Thank You!")).toBeVisible({ timeout: 30_000 });
  expect((await api.get(`/art-work/${idOf(aw)}`)).artWorkStatus).toBe("approved");
});

test("asking for changes: the client marks the design with the pen; the marked page is kept with the decision", async ({ page, api, seed }) => {
  const m = await seed.seedOrderMasters();
  const tag = `CM${Date.now() % 100000}`;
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
  const aw = rowsOf(await api.get(`/art-work/by-sob/${idOf(sob)}`))[0] ?? await api.get(`/art-work/by-sob/${idOf(sob)}`);
  await api.patch(`/art-work/${idOf(aw)}`, { nvz: ["Batch No"] });
  const sent = await api.post(`/art-work/${idOf(aw)}/send-link`, { googleDriveLinks: ["https://drive.google.com/file/d/1AbCdEfGh/view"], email: "patelaryan2707+client-marks@gmail.com" });

  await page.goto(sent.approvalLink);
  await expect(page.getByTestId("job-details-toggle")).toBeVisible({ timeout: 30_000 });
  const choices = page.locator('label:has(input[name="approval"]) >> visible=true');
  await choices.nth(1).click();
  await expect(page.getByTestId("markup-tools")).toBeVisible();
  // The pen, and a stroke across the design
  await page.getByTestId("markup-tools").locator("button").first().click();
  const canvas = page.locator("canvas[style*='z-index: 10'] >> visible=true").first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 10; i += 1) await page.mouse.move(box.x + box.width * (0.3 + i * 0.03), box.y + box.height * (0.3 + i * 0.02));
  await page.mouse.up();
  await page.locator('textarea[placeholder="Enter revision notes (maximum 500 characters)"] >> visible=true').first().fill("Make the logo bigger");
  await page.locator('input[placeholder="John Doe"] >> visible=true').fill("Ravi Mehta");
  const sentDecision = page.waitForRequest((r) => r.url().includes("/submit") && r.method() === "POST");
  await page.locator('button:has-text("Send my changes") >> visible=true').click();
  const body = (await sentDecision).postDataJSON();
  expect(body.decision).toBe("Need Correction");
  expect(Array.isArray(body.annotatedImages) && body.annotatedImages.length).toBeTruthy();
  expect(JSON.stringify(body).length).toBeLessThan(1_000_000);
  await expect(page.getByText("Thank You!")).toBeVisible({ timeout: 30_000 });
  // The staff form: the marked page, a stored file
  const form = await api.get(`/art-work/${idOf(aw)}`);
  const entry = (form.versions ?? []).find((v) => v.clientDecision === "Need Correction");
  expect(entry?.clientMarkedPages?.length).toBe(body.annotatedImages.length);
  expect(entry.clientMarkedPages[0]).toMatch(/^files\//);
});
