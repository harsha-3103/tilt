CREATE TABLE "price_hours" (
	"asset" text NOT NULL,
	"hour_at" bigint NOT NULL,
	"price" double precision,
	CONSTRAINT "price_hours_asset_hour_at_pk" PRIMARY KEY("asset","hour_at")
);
--> statement-breakpoint
ALTER TABLE "record_findings" ADD COLUMN "trades" jsonb;