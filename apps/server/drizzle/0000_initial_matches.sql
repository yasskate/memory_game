CREATE TYPE "public"."cancel_reason" AS ENUM('server-update', 'both-absent', 'owner-lost', 'persistence-failure', 'user-deleted', 'creator-cancelled');--> statement-breakpoint
CREATE TYPE "public"."deleted_kind" AS ENUM('guest', 'player');--> statement-breakpoint
CREATE TYPE "public"."difficulty" AS ENUM('easy', 'medium', 'hard');--> statement-breakpoint
CREATE TYPE "public"."end_reason" AS ENUM('completed', 'forfeit');--> statement-breakpoint
CREATE TYPE "public"."forfeit_cause" AS ENUM('disconnect', 'leave', 'inactivity');--> statement-breakpoint
CREATE TYPE "public"."match_mode" AS ENUM('solo', 'versus');--> statement-breakpoint
CREATE TYPE "public"."match_status" AS ENUM('waiting', 'playing', 'finished', 'expired', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."player_outcome" AS ENUM('win', 'loss', 'draw');--> statement-breakpoint
CREATE TABLE "deletion_log" (
	"user_id" text PRIMARY KEY NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "match_players" (
	"match_id" uuid NOT NULL,
	"seat" integer NOT NULL,
	"user_id" text,
	"nickname" text,
	"deleted_kind" "deleted_kind",
	"moves" integer DEFAULT 0 NOT NULL,
	"pairs" integer DEFAULT 0 NOT NULL,
	"outcome" "player_outcome",
	CONSTRAINT "match_players_match_id_seat_pk" PRIMARY KEY("match_id","seat"),
	CONSTRAINT "match_players_match_user" UNIQUE("match_id","user_id"),
	CONSTRAINT "match_players_seat" CHECK ("match_players"."seat" in (0, 1))
);
--> statement-breakpoint
CREATE TABLE "matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text,
	"mode" "match_mode" NOT NULL,
	"difficulty" "difficulty" NOT NULL,
	"status" "match_status" NOT NULL,
	"end_reason" "end_reason",
	"forfeit_cause" "forfeit_cause",
	"cancel_reason" "cancel_reason",
	"created_by" text,
	"owner_instance" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"total_moves" integer,
	"duration_ms" integer,
	"rematch_of" uuid,
	"client_game_id" uuid,
	"played_at" timestamp with time zone,
	CONSTRAINT "matches_code_unique" UNIQUE("code"),
	CONSTRAINT "matches_rematch_of_unique" UNIQUE("rematch_of"),
	CONSTRAINT "matches_created_by_client_game_id" UNIQUE("created_by","client_game_id"),
	CONSTRAINT "matches_versus_has_code" CHECK ("matches"."mode" = 'solo' or "matches"."code" is not null)
);
--> statement-breakpoint
CREATE TABLE "server_instances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_match_id_matches_id_fk" FOREIGN KEY ("match_id") REFERENCES "public"."matches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_owner_instance_server_instances_id_fk" FOREIGN KEY ("owner_instance") REFERENCES "public"."server_instances"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "matches" ADD CONSTRAINT "matches_rematch_of_matches_id_fk" FOREIGN KEY ("rematch_of") REFERENCES "public"."matches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "match_players_user_match_idx" ON "match_players" USING btree ("user_id","match_id");--> statement-breakpoint
CREATE INDEX "matches_finished_at_id_idx" ON "matches" USING btree ("finished_at","id");--> statement-breakpoint
CREATE INDEX "matches_status_expires_at_idx" ON "matches" USING btree ("status","expires_at");