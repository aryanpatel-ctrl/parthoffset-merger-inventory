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
