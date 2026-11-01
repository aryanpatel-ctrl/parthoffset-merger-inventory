DROP INDEX "clients_tenant_active_email";--> statement-breakpoint
CREATE INDEX "clients_tenant_email" ON "clients" USING btree ("tenant_id",lower("email"));