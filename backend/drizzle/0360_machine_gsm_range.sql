-- Machine capability (the architecture flow, APS: "GSM handling"): the lightest and heaviest paper a machine takes.
-- None given: any weight. A job whose paper is outside it is not placed on the machine
ALTER TABLE "machines" ADD COLUMN "min_gsm" integer, ADD COLUMN "max_gsm" integer;
--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_gsm" CHECK (coalesce("machines"."min_gsm", 1) between 1 and 2000 and coalesce("machines"."max_gsm", 1) between 1 and 2000 and coalesce("machines"."min_gsm" <= "machines"."max_gsm", true));
