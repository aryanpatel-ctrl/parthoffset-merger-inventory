-- updated_at is never stale (ERPNext comparison 2026-12-01, item 7; ERPNext: every document's modified): a row that
-- changes gets now() unless the statement set updated_at to a time of its own (the data move keeps the current app's
-- times). One function, set_updated_at(), on every table that has updated_at (58 at 0206); a new table with updated_at
-- adds the same trigger in its migration (test/db-conventions.test.ts finds one that does not). A write that changes
-- nothing leaves it as it was.
CREATE OR REPLACE FUNCTION "set_updated_at"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'updated_at' AND tb.table_type = 'BASE TABLE' ORDER BY 1
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON public.%I', t || '_updated_at', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()', t || '_updated_at', t);
  END LOOP;
END
$$;
