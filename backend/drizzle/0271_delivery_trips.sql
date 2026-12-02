-- Delivery Trip, Driver and Vehicle, as ERPNext (owner 2026-12-02; ERPNext: Delivery Trip, Delivery Stop, Driver, Vehicle):
--   vehicles        a vehicle the goods go in (ERPNext: Vehicle): License Plate (once per company), Make, Model, Fuel
--                   Type, Chassis No, Acquisition Date, Odometer Value (Last), insurance, Last Carbon Check (PUC),
--                   Color; active or not (never deleted)
--   drivers         a driver (ERPNext: Driver): Full Name, Status (Active / Suspended / Left), Transporter (a
--                   supplier), Cellphone Number, License Number, Issuing Date, Expiry Date, Address
--   delivery_trips  a trip (document DT-YYYY-####): Vehicle, Driver, Departure Time, Total Estimated Distance (km);
--                   Draft → Scheduled (submitted) → In Transit (a stop visited) → Completed (every stop visited); Cancelled
--   delivery_stops  its stops in order: Customer, Address, Contact, the Dispatch delivered there, Visited, Estimated
--                   Arrival, Distance, Details
--   dispatches.delivery_trip_id / driver_name  the trip a dispatch goes on and its driver (ERPNext: the Delivery Note's
--                   Delivery Trip, Driver, Driver Name; its Vehicle No as well)
CREATE TABLE "vehicles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"license_plate" text NOT NULL,
	"make" text,
	"model" text,
	"fuel_type" text,
	"chassis_no" text,
	"acquisition_date" date,
	"last_odometer" integer,
	"insurance_company" text,
	"policy_no" text,
	"insurance_start_date" date,
	"insurance_end_date" date,
	"last_carbon_check" date,
	"color" text,
	"status" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vehicles_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "vehicles_status" CHECK ("vehicles"."status" in (0, 1)),
	CONSTRAINT "vehicles_fuel_type" CHECK ("vehicles"."fuel_type" is null or "vehicles"."fuel_type" in ('Petrol', 'Diesel', 'Natural Gas', 'Electric')),
	CONSTRAINT "vehicles_license_plate" CHECK (length("vehicles"."license_plate") between 1 and 20),
	CONSTRAINT "vehicles_odometer" CHECK ("vehicles"."last_odometer" is null or "vehicles"."last_odometer" >= 0),
	CONSTRAINT "vehicles_insurance_dates" CHECK ("vehicles"."insurance_end_date" is null or "vehicles"."insurance_start_date" is null or "vehicles"."insurance_end_date" >= "vehicles"."insurance_start_date")
);
--> statement-breakpoint
CREATE TABLE "drivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"driver_status" text DEFAULT 'Active' NOT NULL,
	"transporter_id" uuid,
	"cell_number" text,
	"license_number" text,
	"issuing_date" date,
	"expiry_date" date,
	"address" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drivers_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "drivers_status" CHECK ("drivers"."driver_status" in ('Active', 'Suspended', 'Left')),
	CONSTRAINT "drivers_full_name" CHECK (length("drivers"."full_name") between 1 and 140),
	CONSTRAINT "drivers_license_dates" CHECK ("drivers"."expiry_date" is null or "drivers"."issuing_date" is null or "drivers"."expiry_date" >= "drivers"."issuing_date")
);
--> statement-breakpoint
CREATE TABLE "delivery_trips" (
	"id" uuid PRIMARY KEY NOT NULL,
	"tenant_id" uuid NOT NULL,
	"company_id" uuid NOT NULL,
	"plant_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"driver_id" uuid,
	"driver_name" text,
	"departure_time" timestamp with time zone NOT NULL,
	"total_distance" numeric(10, 2),
	"submitted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_trips_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "delivery_trips_distance" CHECK ("delivery_trips"."total_distance" is null or "delivery_trips"."total_distance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_stops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"trip_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"client_id" uuid,
	"address" text NOT NULL,
	"contact" text,
	"dispatch_id" uuid,
	"visited" boolean DEFAULT false NOT NULL,
	"visited_at" timestamp with time zone,
	"estimated_arrival" timestamp with time zone,
	"distance" numeric(10, 2),
	"details" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_stops_tenant_id" UNIQUE("tenant_id","id"),
	CONSTRAINT "delivery_stops_line_no_positive" CHECK ("delivery_stops"."line_no" > 0),
	CONSTRAINT "delivery_stops_address" CHECK (length("delivery_stops"."address") between 1 and 1000),
	CONSTRAINT "delivery_stops_distance" CHECK ("delivery_stops"."distance" is null or "delivery_stops"."distance" >= 0),
	CONSTRAINT "delivery_stops_details" CHECK ("delivery_stops"."details" is null or length("delivery_stops"."details") <= 2000),
	CONSTRAINT "delivery_stops_visited_at" CHECK ("delivery_stops"."visited" = ("delivery_stops"."visited_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "delivery_trip_id" uuid;
--> statement-breakpoint
ALTER TABLE "dispatches" ADD COLUMN "driver_name" text;
--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_transporter_fk" FOREIGN KEY ("tenant_id","transporter_id") REFERENCES "public"."suppliers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_doc_fk" FOREIGN KEY ("tenant_id","id") REFERENCES "public"."documents"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_company_fk" FOREIGN KEY ("tenant_id","company_id") REFERENCES "public"."companies"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_plant_fk" FOREIGN KEY ("tenant_id","plant_id") REFERENCES "public"."plants"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_vehicle_fk" FOREIGN KEY ("tenant_id","vehicle_id") REFERENCES "public"."vehicles"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_trips" ADD CONSTRAINT "delivery_trips_driver_fk" FOREIGN KEY ("tenant_id","driver_id") REFERENCES "public"."drivers"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_trip_fk" FOREIGN KEY ("tenant_id","trip_id") REFERENCES "public"."delivery_trips"("tenant_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_client_fk" FOREIGN KEY ("tenant_id","client_id") REFERENCES "public"."clients"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_stops" ADD CONSTRAINT "delivery_stops_dispatch_fk" FOREIGN KEY ("tenant_id","dispatch_id") REFERENCES "public"."dispatches"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_delivery_trip_fk" FOREIGN KEY ("tenant_id","delivery_trip_id") REFERENCES "public"."delivery_trips"("tenant_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "vehicles_license_plate_once" ON "vehicles" USING btree ("tenant_id","company_id",upper("license_plate"));
--> statement-breakpoint
CREATE INDEX "vehicles_company_id_fk_idx" ON "vehicles" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "drivers_company_id_fk_idx" ON "drivers" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "drivers_transporter_id_fk_idx" ON "drivers" USING btree ("tenant_id","transporter_id");
--> statement-breakpoint
CREATE INDEX "delivery_trips_company_id_fk_idx" ON "delivery_trips" USING btree ("tenant_id","company_id");
--> statement-breakpoint
CREATE INDEX "delivery_trips_plant_id_fk_idx" ON "delivery_trips" USING btree ("tenant_id","plant_id");
--> statement-breakpoint
CREATE INDEX "delivery_trips_vehicle_id_fk_idx" ON "delivery_trips" USING btree ("tenant_id","vehicle_id");
--> statement-breakpoint
CREATE INDEX "delivery_trips_driver_id_fk_idx" ON "delivery_trips" USING btree ("tenant_id","driver_id");
--> statement-breakpoint
CREATE INDEX "delivery_stops_trip_id_fk_idx" ON "delivery_stops" USING btree ("tenant_id","trip_id");
--> statement-breakpoint
CREATE INDEX "delivery_stops_client_id_fk_idx" ON "delivery_stops" USING btree ("tenant_id","client_id");
--> statement-breakpoint
CREATE INDEX "delivery_stops_dispatch_id_fk_idx" ON "delivery_stops" USING btree ("tenant_id","dispatch_id");
--> statement-breakpoint
CREATE INDEX "dispatches_delivery_trip_id_fk_idx" ON "dispatches" USING btree ("tenant_id","delivery_trip_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_stops_line_no" ON "delivery_stops" USING btree ("trip_id","line_no");
--> statement-breakpoint
CREATE TRIGGER "delivery_stops_line_no" BEFORE INSERT ON "delivery_stops" FOR EACH ROW EXECUTE FUNCTION "next_line_no"('trip_id');
--> statement-breakpoint
CREATE TRIGGER "vehicles_updated_at" BEFORE UPDATE ON "vehicles" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "drivers_updated_at" BEFORE UPDATE ON "drivers" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "delivery_trips_updated_at" BEFORE UPDATE ON "delivery_trips" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER "delivery_stops_updated_at" BEFORE UPDATE ON "delivery_stops" FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
ALTER TABLE "vehicles" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vehicles" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "vehicles" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "drivers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "drivers" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "drivers" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "delivery_trips" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_trips" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "delivery_trips" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "delivery_stops" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_stops" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "delivery_stops" USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid) WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
-- The Delivery Trip's statuses (documents.status follows them: 0201)
INSERT INTO "meta"."doc_type_statuses" (doc_type, status) VALUES ('DT', 'draft'), ('DT', 'scheduled'), ('DT', 'in_transit'), ('DT', 'completed'), ('DT', 'cancelled')
ON CONFLICT DO NOTHING;
