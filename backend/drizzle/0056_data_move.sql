CREATE TABLE "data_move_ids" (
	"tenant_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"target_table" text NOT NULL,
	"target_id" uuid NOT NULL,
	"object_type" text NOT NULL,
	"run_id" uuid NOT NULL,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seq" integer,
	CONSTRAINT "data_move_ids_tenant_id_source_source_id_target_table_pk" PRIMARY KEY("tenant_id","source","source_id","target_table")
);
--> statement-breakpoint
CREATE TABLE "data_move_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"source_db" text NOT NULL,
	"mode" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "data_move_ids" ADD CONSTRAINT "data_move_ids_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_move_ids" ADD CONSTRAINT "data_move_ids_run_fk" FOREIGN KEY ("run_id") REFERENCES "public"."data_move_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "data_move_runs" ADD CONSTRAINT "data_move_runs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "data_move_ids_target" ON "data_move_ids" USING btree ("tenant_id","target_id");--> statement-breakpoint
CREATE INDEX "data_move_runs_tenant" ON "data_move_runs" USING btree ("tenant_id","started_at");