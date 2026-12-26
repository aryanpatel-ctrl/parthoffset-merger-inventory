-- How the paper is cut (owner 2026-12-26: the old card's cut pictures on the Job Plan): a cut in 3 is made three ways, so
-- the number alone does not tell the cutter. Empty: not chosen
ALTER TABLE "job_plans" ADD COLUMN "paper_cut_pattern" text;
--> statement-breakpoint
ALTER TABLE "job_plans" ADD CONSTRAINT "job_plans_cut_pattern" CHECK ("job_plans"."paper_cut_pattern" is null or "job_plans"."paper_cut_pattern" in ('1x1', '1/2', '1x3', '2x2', 'lshape', '3rows', '2x3', '2x4'));
