/**
 * The Paper form's size unit (owner 2026-11-03: some papers come in cm): a size typed in cm is kept in inches for the
 * other screens and shows again in cm on its form; the minimum stock level and reorder qty are optional (the item's
 * reorder level, owner 2026-11-02).
 */
import { test, expect } from "./fixtures";

const idOf = (d) => d?.data?._id || d?._id || d?.id;

test("a paper typed in cm: saved in inches (the same Kg conversion as the inch sheet), shown in cm when opened again", async ({ page, api }) => {
  const made = await api.post("/paper", { paperType: ((t) => t?._id ?? t?.id)(await api.post("/paper-type", { name: "PT Size Unit", status: 1 })), quality: "Size Unit Board", gsm: 300, mill: "ITC", hsnCode: "4810", sizeUnit: "cm", sizeWidth: "58.42", sizeLength: "91.44", status: "1" });
  const saved = await api.get(`/paper/${idOf(made)}`);
  expect(saved).toMatchObject({ sizeUnit: "cm", sizeWidth: "23.00 (584.20 mm)", sizeLength: "36.00 (914.40 mm)" });

  await page.goto(`/admin/paper/update/${idOf(made)}`);
  await expect(page.getByPlaceholder("Enter Size Width (In cm)")).toHaveValue("58.42 (23.00 in)");
  await expect(page.getByPlaceholder("Enter Size Length (In cm)")).toHaveValue("91.44 (36.00 in)");
  // Inches chosen on the Size Unit dropdown (showing cm): the same sheet, in inches
  await page.getByRole("button", { name: "cm", exact: true }).click();
  await page.getByRole("menuitem", { name: "Inch", exact: true }).click();
  await expect(page.getByPlaceholder("Enter Size Width (In Inch)")).toHaveValue("23.00 (584.20 mm)");
  await expect(page.getByPlaceholder("Enter Size Length (In Inch)")).toHaveValue("36.00 (914.40 mm)");
});
