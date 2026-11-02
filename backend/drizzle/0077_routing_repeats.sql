DROP INDEX "routing_steps_operation";--> statement-breakpoint
CREATE INDEX "routing_steps_operation" ON "routing_steps" USING btree ("routing_id","operation");