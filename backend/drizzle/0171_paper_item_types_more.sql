-- Owner 2026-11-22: the other quality spellings of paper items linked to their Paper Type by mill and GSM: CYXL (Cyber
-- XL), Carte Lumina, GC 2 (the FBB grade) and Pearl XL (ITC) are FBB; Pearl Pac, CPB, UNIT 1 and C1S (NR Agarwal
-- duplex board) are GBD; GLOSS (90 GSM, BILT) is Art Paper. Omega, GOLd, IMPO, OLD MIX and test papers stay without a
-- type until the owner chooses it on the Paper form (the Job Sheet check does not apply to them).
UPDATE "items" i SET "attributes" = i.attributes || jsonb_build_object('paperTypeId', pt.id::text), "updated_at" = now()
  FROM "paper_types" pt
  WHERE i.item_type = 'paper' AND pt.tenant_id = i.tenant_id AND NOT (i.attributes ? 'paperTypeId')
    AND lower(trim(pt.name)) = lower(CASE lower(trim(i.attributes ->> 'quality'))
      WHEN 'cyxl' THEN 'FBB' WHEN 'carte lumina' THEN 'FBB' WHEN 'gc 2' THEN 'FBB' WHEN 'pearl xl' THEN 'FBB'
      WHEN 'pearl pac' THEN 'GBD' WHEN 'cpb' THEN 'GBD' WHEN 'unit 1' THEN 'GBD' WHEN 'c1s' THEN 'GBD'
      WHEN 'gloss' THEN 'Art Paper'
    END);
