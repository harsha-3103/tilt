CREATE TABLE "market_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"taken_at" timestamp with time zone NOT NULL,
	"prices" jsonb NOT NULL,
	"market" jsonb NOT NULL,
	"fetched_at" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "manual_account_value_usd" double precision;--> statement-breakpoint
CREATE INDEX "market_snapshots_taken_idx" ON "market_snapshots" USING btree ("taken_at");