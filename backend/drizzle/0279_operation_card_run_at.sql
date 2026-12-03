-- Owner 2026-12-03: a Ready Operation Card asks once where it runs, In house or Outward (at a job worker), and keeps the
-- answer: never asked again once chosen, or once it has entries or runs on a machine. Cards already outside are
-- Outward; cards already worked on (an entry or a run) are In house; the rest are asked when they are opened Ready
ALTER TABLE "operation_cards" ADD COLUMN "run_at" text;
ALTER TABLE "operation_cards" ADD CONSTRAINT "operation_cards_run_at" CHECK ("run_at" is null or "run_at" in ('in_house', 'outward'));
UPDATE "operation_cards" SET "run_at" = 'outward' WHERE "outside";
UPDATE "operation_cards" c SET "run_at" = 'in_house'
  WHERE c."run_at" is null
    AND (EXISTS (SELECT 1 FROM "operation_card_rows" r WHERE r."card_id" = c."id")
      OR EXISTS (SELECT 1 FROM "operation_card_timers" t WHERE t."opc_id" = c."id"));
