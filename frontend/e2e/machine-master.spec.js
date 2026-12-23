/**
 * The Machine master screen keeps a machine's work-centre figures (owner 2026-11-02: speed per hour, make-ready and
 * change-over minutes, cost per hour, sheet sizes in inches): what was saved shows again on its form.
 */
import { test, expect } from "./fixtures";

const idOf = (d) => d?.data?._id || d?._id || d?.id;

test("the Machine form shows the saved speed, make-ready and change-over times, cost per hour and sheet sizes", async ({ page, api }) => {
  const machine = await api.post("/machine", {
    machineIdentifier: "HD-102", machineName: "Heidelberg CD 102", machineType: "Printing Machine", operationKinds: ["printing"], maxColours: 4, plateType: "CTP", plateSizeLength: "31.10", plateSizeWidth: "40.55",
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

test("hours a day are set on the Machine form: blank and 25 are refused, what is saved is kept", async ({ page, api }) => {
  const machine = await api.post("/machine", {
    machineIdentifier: "KM-640", machineName: "Komori 640 Hours", machineType: "Printing Machine", operationKinds: ["printing"], maxColours: 4, plateType: "CTP", plateSizeLength: "31.10", plateSizeWidth: "40.55", gripper: "0.39", underDepartment: "Printing",
    machineSpeed: "14000", makeReadyTime: "30", jobChangeOverTime: "15", costPerHour: "1500", machineOperator: "Ramesh", assistantOperator: "Suresh", userList: "Ramesh",
    maximumSheetSizeLength: "40", maximumSheetSizeWidth: "28", minimumSheetSizeLength: "14", minimumSheetSizeWidth: "10",
  });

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
});

test("the Process Master: one row per process; Foil stamping opened, Outsource ticked, its job worker picked, saved and kept; nothing but real machines on the Machine master", async ({ page, api }) => {
  await api.post("/machine", { machineName: "Komori 640 Process", machineType: "Printing Machine", operationKinds: ["printing"], maxColours: 4 });
  await api.post("/vendor", { vendorCode: "PARV0901", vendorName: "Sharma Foil Works", phoneNo: "9876543210", email: "patelaryan2707+jw@gmail.com", officeAddress: "Naroda", status: 1 });

  await page.goto("/admin/process-master");
  const foil = page.getByTestId("process-foil");
  await expect(foil).toContainText("Foil stamping", { timeout: 30000 });
  await expect(page.getByTestId("process-printing")).toContainText("Chosen per job");
  await expect(page.getByTestId("process-printing")).toContainText("Paper, Ink & chemical, Printing plate");

  await foil.getByRole("button", { name: "Edit Foil stamping" }).click();
  const form = page.getByTestId("process-form-foil");
  await form.getByText("Outsourced to job workers").click();
  await expect(form.getByRole("checkbox", { name: "Outsource" })).toBeChecked();
  // Outsourced with no job worker: said, not saved
  await form.getByRole("button", { name: "Save" }).click();
  // Said under the Job workers box (a validation message is not a toast)
  await expect(form.getByText("Choose its job workers")).toBeVisible();
  await form.getByTestId("process-job-workers").getByText("Select Job Workers").click({ force: true });
  await page.getByRole("menuitem", { name: "Sharma Foil Works" }).click();
  await page.keyboard.press("Escape");
  await form.getByRole("combobox", { name: "Normally done at" }).selectOption({ label: "Sharma Foil Works (outside)" });
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form).toHaveCount(0, { timeout: 15000 });
  await expect(foil).toContainText("Sharma Foil Works");

  await page.reload();
  await page.getByTestId("process-foil").getByRole("button", { name: "Edit Foil stamping" }).click();
  await expect(page.getByTestId("process-form-foil").getByRole("checkbox", { name: "Outsource" })).toBeChecked({ timeout: 30000 });
  await expect(page.getByTestId("process-form-foil").getByRole("combobox", { name: "Normally done at" })).toHaveValue(/^jobWorker:/);

  await page.goto("/admin/machine");
  await expect(page.getByText("Komori 640 Process")).toBeVisible({ timeout: 30000 });
  await expect(page.getByText("Sharma Foil Works")).toHaveCount(0);
});

