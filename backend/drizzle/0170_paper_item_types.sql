-- Owner 2026-11-22 ("take from your side the good decision"): a paper item has its Paper Type (Master › Paper Type, the
-- order's), its quality staying its brand or grade. Each paper is linked by its quality's name; the qualities no Paper
-- Type is named for, by their mill and GSM: Cyber XL, Cart Lumina (ITC) and CMPC (IPT) are folding box boards (FBB);
-- B Grade (58 GSM, Raina) is uncoated printing paper (Maplitho); Power and PEARL (NR Agarwal, 290-350 GSM duplex board)
-- grey back duplex (GBD). A paper changes its type on its own form.
-- paper_types.uncoated: the ink calculator lays its uncoated g/m² on it (was a list of quality names in the ink setting)
ALTER TABLE "paper_types" ADD COLUMN "uncoated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "paper_types" pt SET "uncoated" = true
  WHERE lower(trim(pt.name)) = 'maplitho'
     OR exists (select 1 from "settings" s, jsonb_array_elements_text(s.value -> 'uncoatedQualities') q
                where s.tenant_id = pt.tenant_id and s.key = 'production.ink_rates' and lower(trim(q)) = lower(trim(pt.name)));--> statement-breakpoint
UPDATE "items" i SET "attributes" = i.attributes || jsonb_build_object('paperTypeId', pt.id::text), "updated_at" = now()
  FROM "paper_types" pt
  WHERE i.item_type = 'paper' AND pt.tenant_id = i.tenant_id AND NOT (i.attributes ? 'paperTypeId')
    AND lower(trim(pt.name)) = lower(trim(coalesce(
      CASE lower(trim(i.attributes ->> 'quality'))
        WHEN 'cyber xl' THEN 'FBB' WHEN 'cart lumina' THEN 'FBB' WHEN 'cmpc' THEN 'FBB'
        WHEN 'b grade' THEN 'Maplitho' WHEN 'power' THEN 'GBD' WHEN 'pearl' THEN 'GBD'
      END, i.attributes ->> 'quality')));
