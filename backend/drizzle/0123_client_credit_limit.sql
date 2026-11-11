-- A client's credit limit (owner 2026-11-09, as SAP's credit management): its open orders' value may not pass it without a
-- release; empty is no limit (as before)
ALTER TABLE "clients" ADD COLUMN "credit_limit" numeric(18, 2);
