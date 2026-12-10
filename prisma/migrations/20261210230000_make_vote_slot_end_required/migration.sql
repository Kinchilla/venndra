-- CONTRACT half of expand-then-contract for EventVote.slotEnd; the EXPAND
-- half is 20261210052407_add_vote_slot_end. Written by hand: `prisma migrate
-- dev` wanted to confirm the unique-key warning interactively. Verified on
-- dev with `prisma migrate diff`, which reported no drift from schema.prisma.

-- Repeat the backfill first, for any vote written by code from before the
-- column existed (between the expand migration and its deploy). Same rule:
-- every such vote was cast for a slot exactly one event long. Touches only
-- rows still missing a value, so it's a no-op where there are none.
UPDATE "EventVote" AS v
SET "slotEnd" = v."slotStart" + make_interval(mins => e."durationMin")
FROM "Event" AS e
WHERE e."id" = v."eventId"
  AND v."slotEnd" IS NULL;

-- AlterTable
ALTER TABLE "EventVote" ALTER COLUMN "slotEnd" SET NOT NULL;

-- Unique per RANGE rather than per start: two windows can start at the same
-- moment ("everyone 1-4pm" and "without Eli 1-8pm"). The new key contains the
-- old one's columns, so nothing that satisfied the old key can violate it.
-- DropIndex
DROP INDEX "EventVote_participantId_slotStart_key";

-- CreateIndex
CREATE UNIQUE INDEX "EventVote_participantId_slotStart_slotEnd_key" ON "EventVote"("participantId", "slotStart", "slotEnd");
