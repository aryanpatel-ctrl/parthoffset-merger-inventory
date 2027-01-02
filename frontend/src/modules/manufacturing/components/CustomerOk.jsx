import { FormControl, SimpleGrid } from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";

/** Faulty goods used as is (owner 2027-01-01): why, who at the customer agreed, and when. v: { concession, customerBy, customerOn } */
export default function CustomerOk({ v, set, testId }) {
  const today = new Date().toLocaleDateString("en-CA");
  return (
    <SimpleGrid columns={3} spacing={2} mb={2}>
      <FormControl><CustomFormLabel>Why used as is</CustomFormLabel><CustomInput value={v.concession || ""} maxLength={500} onChange={(e) => set("concession", e.target.value)} aria-label="Why used as is" data-testid={`${testId}-concession`} /></FormControl>
      <FormControl><CustomFormLabel>Who at the customer agreed</CustomFormLabel><CustomInput value={v.customerBy || ""} maxLength={120} onChange={(e) => set("customerBy", e.target.value)} aria-label="Who at the customer agreed" data-testid={`${testId}-customer-by`} /></FormControl>
      <FormControl><CustomFormLabel>Agreed on</CustomFormLabel><CustomInput type="date" max={today} value={v.customerOn || today} onChange={(e) => set("customerOn", e.target.value)} aria-label="Agreed on" data-testid={`${testId}-customer-on`} /></FormControl>
    </SimpleGrid>
  );
}

/** What is missing before it is saved; "": nothing */
export const customerOkWhy = (useAsIs, v, asked) => {
  if (!(Number(useAsIs) > 0)) return "";
  if ((v.concession || "").trim().length < 3) return "Say why it is used as is";
  return asked && (v.customerBy || "").trim().length < 2 ? "Who at the customer agreed to use it as is?" : "";
};
