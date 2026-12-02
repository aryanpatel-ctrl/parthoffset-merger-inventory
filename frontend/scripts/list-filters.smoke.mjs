// List filters and dates (audit 2026-11-23, FRONTEND-SHARED-10 / -16 / -24): date filters cover whole days in the
// company's zone, DD/MM/YYYY shows the company's day, and the column filters keep codes as text.
// Run: node scripts/list-filters.smoke.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";

const SRC = new URL("../src", import.meta.url).pathname;

// One bundle (the app's extensionless imports, the API client's import.meta.env), so every module shares one zone
const out = await build({
  stdin: {
    contents: [
      'export * from "./utils/companyTime";',
      'export { formatDateForDisplay, formatDateTimeForDisplay } from "./utils/dateHelpers";',
      'export { filtersToQuery } from "./Admin/layouts/listQuery";',
    ].join("\n"),
    resolveDir: SRC,
    loader: "js",
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  define: { "import.meta.env": "{}" },
  logLevel: "silent",
});
const {
  setCompanyTimeZone, startOfDayIn, endOfDayIn, formatDateForDisplay, formatDateTimeForDisplay, filtersToQuery,
} = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);

// India (UTC+5:30): 28 Oct starts 27 Oct 18:30 UTC and ends 28 Oct 18:29:59.999 UTC
setCompanyTimeZone("Asia/Kolkata");
assert.equal(new Date(startOfDayIn("2026-10-28")).toISOString(), "2026-10-27T18:30:00.000Z");
assert.equal(new Date(endOfDayIn("2026-10-28")).toISOString(), "2026-10-28T18:29:59.999Z");
// The first of a month and of a year
assert.equal(new Date(startOfDayIn("2026-03-01")).toISOString(), "2026-02-28T18:30:00.000Z");
assert.equal(new Date(startOfDayIn("2027-01-01")).toISOString(), "2026-12-31T18:30:00.000Z");
// Another company's zone: its own boundaries, not India's
setCompanyTimeZone("Europe/London");
assert.equal(new Date(startOfDayIn("2026-07-15")).toISOString(), "2026-07-14T23:00:00.000Z");
assert.equal(new Date(endOfDayIn("2026-07-15")).toISOString(), "2026-07-15T22:59:59.999Z");
assert.equal(new Date(startOfDayIn("2026-12-15")).toISOString(), "2026-12-15T00:00:00.000Z");

// DD/MM/YYYY display: the company's day, whatever the browser's zone; a calendar date as it is
setCompanyTimeZone("Asia/Kolkata");
assert.equal(formatDateForDisplay("2026-10-27T20:00:00.000Z"), "28/10/2026");
assert.equal(formatDateTimeForDisplay("2026-10-27T20:00:00.000Z"), "28/10/2026 01:30");
assert.equal(formatDateForDisplay("2026-10-28"), "28/10/2026");
assert.equal(formatDateForDisplay(null), "");
assert.equal(formatDateForDisplay("not a date"), "");
setCompanyTimeZone("America/New_York");
assert.equal(formatDateForDisplay("2026-10-28"), "28/10/2026");
assert.equal(formatDateForDisplay("2026-10-28T02:00:00.000Z"), "27/10/2026");

const one = (searchType, searchValue) => filtersToQuery([{ columnName: "code", searchType, searchValue }]).$and?.[0]?.code;

// A code with leading zeros stays text; a plain number compares as a number
assert.deepEqual(one("eq", "00045"), { $eq: "00045" });
assert.deepEqual(one("eq", "45"), { $eq: 45 });
assert.deepEqual(one("gte", "2.5"), { $gte: 2.5 });
// Blank-padded or space-only values: trimmed, and a space-only one filters nothing
assert.deepEqual(one("eq", " 12 "), { $eq: 12 });
assert.equal(one("eq", "   "), undefined);
// Text searches keep the typed text (no number) and take pattern letters literally
assert.deepEqual(one("startsWith", "0012"), { $regex: "^0012", $options: "i" });
assert.deepEqual(one("contains", "A.B (2)"), { $regex: "A\\.B \\(2\\)", $options: "i" });
assert.ok(new RegExp(one("contains", "A.B (2)").$regex, "i").test("box a.b (2) lid"));
assert.ok(!new RegExp(one("contains", "A.B").$regex, "i").test("AxB"));
// Between keeps both ends
assert.deepEqual(one("between", "2026-10-01T00:00:00.000Z,2026-10-31T23:59:59.999Z"), { $gte: "2026-10-01T00:00:00.000Z", $lte: "2026-10-31T23:59:59.999Z" });

console.log("list-filters smoke: ok");
