-- CreateEnum
CREATE TYPE "VotingMode" AS ENUM ('RANKED', 'UNRANKED');

-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "votingMode" "VotingMode" NOT NULL DEFAULT 'RANKED';
