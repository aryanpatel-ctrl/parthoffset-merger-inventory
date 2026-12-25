-- Owner 2026-12-24: the ArtWork and Job Sheet screens are the old team's, same to same (their production branch), with
-- only the ink and the coating / lamination calculation added. The Rev3 checks those screens no longer show are off, so
-- nothing waits for a box no one sees: the prepress check (0317), the ArtWork lock (0316) and the Job Sheet's Complete
-- material lines. Their code stays: Settings turns each on again (with its screen) where wanted
UPDATE "settings" SET "value" = 'false'::jsonb
WHERE "key" IN ('artwork.prepress_required', 'artwork.lock_required', 'production.job_sheet_materials_complete', 'production.job_sheet_packing_complete');
