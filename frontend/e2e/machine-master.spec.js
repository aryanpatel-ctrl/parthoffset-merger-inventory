/**
 * The Machine master screen keeps a machine's work-centre figures (owner 2026-11-02: speed per hour, make-ready and
 * change-over minutes, cost per hour, sheet sizes in inches): what was saved shows again on its form.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => d?.data?._id || d?._id || d?.id;

test("the Machine form shows the saved speed, make-ready and change-over times, cost per hour and sheet sizes", async ({ page, api }) => {
  const machine = await api.post("/machine", {
    machineIdentifier: "HD-102", machineName: "Heidelberg CD 102", machineType: "Printing Machine", plateType: "CTP", plateSizeLength: "31.10", plateSizeWidth: "40.55",
    machineSpeed: "8000", makeReadyTime: "30", jobChangeOverTime: "15", costPerHour: "1500",
    maximumSheetSizeLength: "40", maximumSheetSizeWidth: "28", minimumSheetSizeLength: "14", minimumSheetSizeWidth: "10",
  });
  await page.goto(`/admin/machine/update/${idOf(machine)}`);
  await expect(page.getByPlaceholder("Enter Machine Speed (Per Hour)")).toHaveValue("8000");
  await expect(page.getByPlaceholder("Enter Make Ready Time (In Minute)")).toHaveValue("30");
  await expect(page.getByPlaceholder("Enter Job Change Over Time (In Minute)")).toHaveValue("15");
  await expect(page.getByPlaceholder("Enter Cost Per Hour")).toHaveValue("1500");
  // L and W, in the form's order: the plate, the largest sheet, the smallest sheet (inches)
  const length = page.getByPlaceholder("L", { exact: true });
  const width = page.getByPlaceholder("W", { exact: true });
  await expect(length.nth(1)).toHaveValue("40");
  await expect(width.nth(1)).toHaveValue("28");
  await expect(length.nth(2)).toHaveValue("14");
  await expect(width.nth(2)).toHaveValue("10");
});

test("hours a day are set on the Machine form: blank and 25 are refused, what is saved reaches the Job Schedule", async ({ page, api }) => {
  const machine = await api.post("/machine", {
    machineIdentifier: "KM-640", machineName: "Komori 640 Hours", machineType: "Printing Machine", plateType: "CTP", plateSizeLength: "31.10", plateSizeWidth: "40.55", gripper: "0.39", underDepartment: "Printing",
    machineSpeed: "14000", makeReadyTime: "30", jobChangeOverTime: "15", costPerHour: "1500", machineOperator: "Ramesh", assistantOperator: "Suresh", userList: "Ramesh",
    maximumSheetSizeLength: "40", maximumSheetSizeWidth: "28", minimumSheetSizeLength: "14", minimumSheetSizeWidth: "10",
  });

  // Idle machines are hidden on the board, and still counted
  await page.goto("/admin/manufacturing/job-schedule");
  await expect(page.getByText(/no hours a day set/)).toContainText("Machine master", { timeout: 30000 });

  await page.goto(`/admin/machine/update/${idOf(machine)}`);
  const hours = page.getByPlaceholder("Enter Hours It Runs A Day");
  await expect(hours).toHaveValue("");
  await page.getByPlaceholder("Enter Cost Per Hour").click();
  await page.keyboard.press("End");
  await page.keyboard.type("0", { delay: 30 });
  await page.getByRole("button", { name: "Update Machine" }).click();
  await expect(page.getByText("Hours A Day is required.")).toBeVisible();

  await hours.click();
  await page.keyboard.type("25", { delay: 30 });
  await page.getByRole("button", { name: "Update Machine" }).click();
  await expect(page.getByText("More than 0 and at most 24 hours")).toBeVisible();

  await hours.click();
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("16", { delay: 30 });
  await expect(hours).toHaveValue("16");
  await page.getByRole("button", { name: "Update Machine" }).click();
  await expect(page).not.toHaveURL(/update/, { timeout: 30000 });

  const saved = await api.get(`/machine/${idOf(machine)}`);
  expect(saved?.data?.capacityHoursPerDay ?? saved?.capacityHoursPerDay).toBe("16");
  await page.goto("/admin/manufacturing/job-schedule");
  await expect(page.getByTestId("schedule-board")).toBeVisible({ timeout: 30000 });
  await page.locator('label[for="idle-machines"]').first().click();
  await expect(page.getByRole("row").filter({ hasText: "Komori 640 Hours" })).toContainText("16 h a day");
});

test("a place with no machine and a job worker: only what it does is asked; the Vendor form marks the job worker, the Machine form gives its steps", async ({ page, api }) => {
  const vendor = await api.post("/vendor", {
    vendorCode: "PARV0901", vendorName: "Sharma Foil Works", mailingName: "Sharma Foil Works", phoneNo: "9876543210", email: "patelaryan2707+jw@gmail.com", officeAddress: "Naroda", status: 1,
    concernPersonName: "Sharma", concernPersonPhoneNo: "9876543210", pincode: "380001", paymentTerms: "30",
    country: { name: "India", iso2: "IN" }, state: { name: "Gujarat", iso2: "GJ" }, city: { name: "Ahmedabad" },
  });
  await page.goto(`/admin/vendor/update/${idOf(vendor)}`);
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.getByRole("menuitem", { name: "Yes: does job steps at their works" }).click();
  await page.getByRole("button", { name: /Update Vendor/ }).click();
  await expect(page).not.toHaveURL(/update/, { timeout: 30000 });
  const marked = await api.get(`/vendor/${idOf(vendor)}`);
  expect(marked?.data?.jobWorker ?? marked?.jobWorker).toBe(true);

  await page.goto("/admin/machine/create");
  await page.getByRole("button", { name: "Select Machine Type" }).click();
  await page.getByRole("menuitem", { name: "Job Worker (outside)" }).click();
  await expect(page.getByPlaceholder("Enter Machine Speed (Per Hour)")).toHaveCount(0);
  await expect(page.getByPlaceholder("Enter Cost Per Hour")).toHaveCount(0);
  await page.getByPlaceholder("Enter Machine Name").click();
  await page.keyboard.type("Sharma Foil Works", { delay: 15 });
  await page.getByRole("button", { name: "Create Machine +" }).click();
  await expect(page.getByText("Say which steps it does.")).toBeVisible();
  await expect(page.getByText("Job Worker is required.")).toBeVisible();

  await page.getByText("Select Steps").click({ force: true });
  await page.getByRole("menuitem", { name: "Foil stamping" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Select Job Worker" }).click();
  await page.getByRole("menuitem", { name: "Sharma Foil Works" }).click();
  await page.getByRole("button", { name: "Create Machine +" }).click();
  await expect(page).not.toHaveURL(/create/, { timeout: 30000 });

  const list = await api.get("/machine?status=1&limit=100");
  const place = (list?.data ?? list).find((m) => m.machineName === "Sharma Foil Works");
  expect(place).toMatchObject({ machineType: "Job Worker", stepNames: "Foil stamping", jobWorkerId: idOf(vendor) });

  // A work area: its name, steps and hours; a saved one opens as saved
  await page.goto("/admin/machine/create");
  await page.getByRole("button", { name: "Select Machine Type" }).click();
  await page.getByRole("menuitem", { name: "Work Area (no machine)" }).click();
  await page.getByPlaceholder("Enter Machine Name").click();
  await page.keyboard.type("Packing Hall", { delay: 15 });
  await page.getByText("Select Steps").click({ force: true });
  await page.getByRole("menuitem", { name: "Packing" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Create Machine +" }).click();
  await expect(page.getByText("Hours A Day is required.")).toBeVisible();
  await page.getByPlaceholder("Enter Hours It Runs A Day").click();
  await page.keyboard.type("10", { delay: 30 });
  await page.getByRole("button", { name: "Create Machine +" }).click();
  await expect(page).not.toHaveURL(/create/, { timeout: 30000 });
  const hall = ((await api.get("/machine?status=1&limit=100"))?.data ?? []).find((m) => m.machineName === "Packing Hall");
  await page.goto(`/admin/machine/update/${idOf(hall)}`);
  await expect(page.getByPlaceholder("Enter Hours It Runs A Day")).toHaveValue("10");
  await expect(page.getByPlaceholder("Enter Machine Speed (Per Hour)")).toHaveCount(0);
  await expect(page.getByText("Packing", { exact: true }).first()).toBeVisible();
});
