-- Owner 2026-12-04: what goes to the job worker with the work besides the sheets (the product's die or block, store
-- material, a reference sample), kept on the Subcontracting Order: [{ kind: tool | inventory | reference, toolId?, itemId?, name, quantity?, uom?, note? }]
ALTER TABLE "subcontracting_orders" ADD COLUMN "goes_with" jsonb DEFAULT '[]'::jsonb NOT NULL;
