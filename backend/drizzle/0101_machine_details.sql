ALTER TABLE "machines" ADD COLUMN "serial_number" text;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "last_calibrated_on" date;--> statement-breakpoint
ALTER TABLE "machines" ADD COLUMN "calibration_due_on" date;--> statement-breakpoint
ALTER TABLE "machines" ADD CONSTRAINT "machines_calibration" CHECK ("machines"."calibration_due_on" is null or "machines"."last_calibrated_on" is null or "machines"."calibration_due_on" >= "machines"."last_calibrated_on");