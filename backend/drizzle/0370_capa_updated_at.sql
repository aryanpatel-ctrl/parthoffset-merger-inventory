-- capa_records (0365) has updated_at without the trigger every such table keeps
CREATE TRIGGER "capa_records_updated_at" BEFORE UPDATE ON "capa_records" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
