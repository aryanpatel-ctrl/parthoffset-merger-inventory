-- mr_lines.reordered_qty was no longer read or written: what a re-order covers is derived from the re-order MR lines
-- (parent_line_id; ProcurementQuantitiesService.reorderCover). Checked on parthoffset_dev 2026-11-28: 0 on every row.
ALTER TABLE "mr_lines" DROP COLUMN "reordered_qty";
