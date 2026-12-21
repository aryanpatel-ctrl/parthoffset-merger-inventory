-- The client's marked pages (the design with their marks stamped on it, as the old team's ArtworkNO-…_changed.jpg),
-- kept as files of the ArtWork; the decision lists which
ALTER TABLE "artwork_decisions" ADD COLUMN "marked_file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
