CREATE TABLE "floor_people" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"department_id" uuid,
	"user_id" uuid,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "floor_people_tenant_id" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "floor_person_work_centres" (
	"tenant_id" uuid NOT NULL,
	"person_id" uuid NOT NULL,
	"machine_id" uuid NOT NULL,
	CONSTRAINT "floor_person_work_centres_person_id_machine_id_pk" PRIMARY KEY("person_id","machine_id")
);
--> statement-breakpoint
CREATE TABLE "reasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"needs_note" boolean DEFAULT false NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reasons_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "reasons_kind" CHECK ("reasons"."kind" = any(array['waste', 'downtime', 'qc_reject', 'close_short', 'reprint']::text[]))
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"starts_at" time NOT NULL,
	"ends_at" time NOT NULL,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shifts_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "shifts_times" CHECK ("shifts"."starts_at" <> "shifts"."ends_at")
);
--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_department_fk" FOREIGN KEY ("tenant_id","department_id") REFERENCES "public"."departments"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_people" ADD CONSTRAINT "floor_people_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."users"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_person_work_centres" ADD CONSTRAINT "floor_person_work_centres_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_person_work_centres" ADD CONSTRAINT "floor_person_work_centres_person_fk" FOREIGN KEY ("tenant_id","person_id") REFERENCES "public"."floor_people"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_person_work_centres" ADD CONSTRAINT "floor_person_work_centres_machine_fk" FOREIGN KEY ("tenant_id","machine_id") REFERENCES "public"."machines"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reasons" ADD CONSTRAINT "reasons_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "floor_people_code" ON "floor_people" USING btree ("tenant_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "floor_people_user" ON "floor_people" USING btree ("tenant_id","user_id") WHERE "floor_people"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "floor_people_plant" ON "floor_people" USING btree ("tenant_id","plant_id");--> statement-breakpoint
CREATE INDEX "floor_person_work_centres_machine" ON "floor_person_work_centres" USING btree ("tenant_id","machine_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reasons_kind_code" ON "reasons" USING btree ("tenant_id","kind","code");--> statement-breakpoint
CREATE UNIQUE INDEX "shifts_plant_name" ON "shifts" USING btree ("tenant_id","plant_id",lower("name")) WHERE "shifts"."status" = 1;--> statement-breakpoint
-- Row-level security for the new tables (same policy as 0001_tenant_isolation)
ALTER TABLE "reasons" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "reasons" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "reasons"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "shifts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "shifts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "shifts"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "floor_people" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "floor_people" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "floor_people"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);--> statement-breakpoint
ALTER TABLE "floor_person_work_centres" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "floor_person_work_centres" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "floor_person_work_centres"
  USING ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = nullif(current_setting('app.tenant_id', true), '')::uuid);
