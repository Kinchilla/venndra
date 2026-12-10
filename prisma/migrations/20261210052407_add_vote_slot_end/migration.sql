-- EXPAND half of expand-then-contract: see the comment on EventVote.slotEnd
-- in schema.prisma. Optional column, no constraint changes.

-- AlterTable
ALTER TABLE "EventVote" ADD COLUMN     "slotEnd" TIMESTAMP(3);

-- Backfill: every existing vote was cast for a slot exactly one event long,
-- so its range ends at slotStart + the event's duration. make_interval takes
-- whole minutes, matching Event.durationMin. Re-running this is harmless --
-- it only touches rows still missing a slotEnd -- which is what the CONTRACT
-- migration will do first, to catch votes written by code from before this
-- deploy.
UPDATE "EventVote" AS v
SET "slotEnd" = v."slotStart" + make_interval(mins => e."durationMin")
FROM "Event" AS e
WHERE e."id" = v."eventId"
  AND v."slotEnd" IS NULL;
