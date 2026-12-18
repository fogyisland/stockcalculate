-- Add timeImputed Boolean to Announcement (Phase 11 T2 review fix).
-- Round-1 fix overloaded the `summary` column with a "date-imputed to <T+1>"
-- marker, which destroyed the column's intended role (real announcement content).
-- This dedicated flag lets ingest record whether the annTime was synthesised
-- (true) or carries a genuine upstream timestamp (false), without touching
-- `summary`. GC-12: announcement table is the only Phase 11 table affected;
-- no pre-existing Phase 10 model is touched.

ALTER TABLE `Announcement`
    ADD COLUMN `timeImputed` TINYINT(1) NOT NULL DEFAULT 0;

-- Backfill: any row whose `summary` column still starts with the round-1
-- marker is by definition an imputed row. Flip the flag and strip the
-- marker so `summary` is free for real content. The LIKE pattern matches
-- the literal round-1 text; the substring removal is idempotent.
UPDATE `Announcement`
   SET `timeImputed` = 1,
       `summary` = NULL
 WHERE `summary` LIKE 'date-imputed to %';
