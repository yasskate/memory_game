ALTER TABLE "user" ADD COLUMN "last_active_at" timestamp with time zone DEFAULT now() NOT NULL;
--> statement-breakpoint
CREATE INDEX "matches_created_by_idx" ON "matches" USING btree ("created_by");
--> statement-breakpoint
-- Existing users count as active now. Sessions and terminal matches may already be gone, so their activity cannot be
-- reconstructed; nobody is deleted within 184 days of this migration (identity only went live shortly before it).
UPDATE "user" SET last_active_at = now();
