CREATE TABLE "day_start_values" (
	"user_id" uuid NOT NULL,
	"time_zone" text NOT NULL,
	"day" text NOT NULL,
	"account_value_usd" double precision NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_weather" (
	"asset" text PRIMARY KEY NOT NULL,
	"hour_at" timestamp with time zone NOT NULL,
	"row" jsonb NOT NULL,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "perps_txs" (
	"signature" text PRIMARY KEY NOT NULL,
	"wallet" text NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone,
	"tx" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "price_points" (
	"asset" text NOT NULL,
	"at" bigint NOT NULL,
	"price" double precision,
	"off_ms" integer,
	CONSTRAINT "price_points_asset_at_pk" PRIMARY KEY("asset","at")
);
--> statement-breakpoint
CREATE TABLE "record_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"engine_version" text NOT NULL,
	"seed" integer NOT NULL,
	"computed_at" timestamp with time zone NOT NULL,
	"json" jsonb NOT NULL,
	"inputs" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "day_start_values" ADD CONSTRAINT "day_start_values_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "record_findings" ADD CONSTRAINT "record_findings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "day_start_values_key" ON "day_start_values" USING btree ("user_id","time_zone","day");--> statement-breakpoint
CREATE INDEX "perps_txs_wallet_idx" ON "perps_txs" USING btree ("wallet","slot");--> statement-breakpoint
CREATE INDEX "record_findings_user_idx" ON "record_findings" USING btree ("user_id","computed_at");