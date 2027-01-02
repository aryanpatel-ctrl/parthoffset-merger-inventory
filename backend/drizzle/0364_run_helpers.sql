-- The helpers working with the operator on a run (the architecture flow, production entry: operator and helper labour);
-- people of the plant's Employees, chosen at Start
ALTER TABLE "work_order_runs" ADD COLUMN "helper_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;
