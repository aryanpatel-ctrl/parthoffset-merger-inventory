import { FormControl, Text } from "@chakra-ui/react";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";

const n = (v) => Number(v || 0).toLocaleString("en-IN");

/** "3,600 of 4,000, 400 short" from a job's forecast; each sales order that will be short by its number */
export const expectedWords = (f) => {
  if (!f) return "";
  const made = f.orders.reduce((t, o) => t + o.expected, 0);
  const want = f.orders.reduce((t, o) => t + o.quantity, 0);
  const short = f.orders.filter((o) => o.short > 0);
  return `${n(made)} of ${n(want)}${short.length ? `, ${f.orders.length > 1 ? short.map((o) => `${o.sobNumber || o.productName || "an order"} ${n(o.short)} short`).join(", ") : `${n(f.short)} short`}` : ""}`;
};
/** Where most was lost, and the sheets that would make it up */
export const expectedMore = (f) => (f?.short > 0 ? [f.at && `most lost at ${f.at.seq} ${f.at.label} (${n(f.at.lost)} ${f.at.unit})`, f.sheets > 0 && `${n(f.sheets)} good sheets more make it up`].filter(Boolean).join("; ") : "");

/** The finished pieces a running job will give, as it stands now (owner 2027-01-01): red when an order will be short */
export function ExpectedField({ forecast, ...rest }) {
  if (!forecast) return null;
  const more = expectedMore(forecast);
  return (
    <FormControl {...rest}><CustomFormLabel>Will give (pcs)</CustomFormLabel>
      <CustomInput value={`${expectedWords(forecast)}${more ? `; ${more}` : ""}`} title={more} isReadOnly color={forecast.short > 0 ? "red.600" : undefined} data-testid="job-expected" /></FormControl>
  );
}
export function ExpectedText({ forecast }) {
  if (!forecast) return "-";
  return <Text as="span" color={forecast.short > 0 ? "red.600" : "green.700"} title={expectedMore(forecast)} data-testid="row-expected">{expectedWords(forecast)}</Text>;
}
