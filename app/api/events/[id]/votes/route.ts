import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "../../../../../lib/prisma";
import { jsonBody } from "../../../../../lib/requestBody";
import { currentUser, unauthorized } from "../../../../../lib/session";

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const sessionUser = await currentUser();
  if (!sessionUser) return unauthorized();

  const event = await prisma.event.findUnique({
    where: { id: params.id },
    include: { participants: true },
  });
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const userId = sessionUser.id;
  const myParticipant = event.participants.find((p) => p.email === sessionUser.email);
  const isInvolved = event.creatorId === userId || !!myParticipant;
  if (!isInvolved) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const myVotes = myParticipant
    ? await prisma.eventVote.findMany({
        where: { participantId: myParticipant.id },
        orderBy: { rank: "asc" },
        select: { slotStart: true, rank: true },
      })
    : [];

  // Fetched raw (not via groupBy) specifically so we can show the
  // organizer WHO voted for a slot and at what rank, not just an
  // aggregate count -- groupBy can compute the count/score but throws
  // away which individual participant each vote belonged to.
  const allVotes = await prisma.eventVote.findMany({
    where: { eventId: event.id },
    include: { participant: { select: { email: true } } },
  });

  const voteTopX = event.voteTopX ?? 0;
  const bySlot = new Map<string, { email: string; rank: number }[]>();
  for (const v of allVotes) {
    const key = v.slotStart.toISOString();
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key)!.push({ email: v.participant.email, rank: v.rank });
  }

  const ranked = event.votingMode === "RANKED";
  const tally = [...bySlot.entries()].map(([slotStart, voters]) => ({
    slotStart,
    voteCount: voters.length,
    // RANKED is Borda-count-style: a rank-1 pick is worth voteTopX points,
    // rank-2 worth voteTopX-1, ... down to 1 point for the lowest rank.
    // UNRANKED is approval-style: every pick is worth 1, so score is just
    // the vote count. Computed here rather than client-side so "most votes"
    // sorting has one definition of score regardless of mode (#55).
    score: ranked ? voters.reduce((sum, v) => sum + (voteTopX + 1 - v.rank), 0) : voters.length,
    voters: voters.sort((a, b) => a.rank - b.rank),
  }));

  return NextResponse.json({
    votingEnabled: event.votingEnabled,
    votingMode: event.votingMode,
    voteTopX: event.voteTopX,
    canVote: myParticipant?.status === "CONNECTED",
    myVotes: myVotes.map((v) => ({ slotStart: v.slotStart.toISOString(), rank: v.rank })),
    tally,
  });
}

const ballotSchema = z.object({
  // ordered: index 0 is the 1st choice, index 1 the 2nd, etc. Unranked
  // events send the same shape; the order is stored but never scored.
  picks: z.array(z.string().datetime()).max(10),
});

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const sessionUser = await currentUser();
  if (!sessionUser) return unauthorized();

  const event = await prisma.event.findUnique({ where: { id: params.id }, include: { participants: true } });
  if (!event) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!event.votingEnabled) return NextResponse.json({ error: "Voting isn't enabled for this event" }, { status: 400 });

  const myParticipant = event.participants.find((p) => p.email === sessionUser.email);
  if (!myParticipant) return NextResponse.json({ error: "You're not a participant on this event" }, { status: 403 });
  if (myParticipant.status !== "CONNECTED") {
    return NextResponse.json({ error: "Connect a calendar before voting" }, { status: 400 });
  }

  const parsed = ballotSchema.safeParse(await jsonBody(req));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const maxPicks = event.voteTopX ?? 10;
  if (parsed.data.picks.length > maxPicks) {
    return NextResponse.json({ error: `You can only vote for up to ${maxPicks} slots` }, { status: 400 });
  }
  if (new Set(parsed.data.picks).size !== parsed.data.picks.length) {
    return NextResponse.json({ error: "Each slot can only appear once in your ballot" }, { status: 400 });
  }

  // Replace the whole ballot atomically -- simpler and safer than trying
  // to diff/patch individual rank changes.
  await prisma.$transaction([
    prisma.eventVote.deleteMany({ where: { participantId: myParticipant.id } }),
    ...parsed.data.picks.map((slotStart, index) =>
      prisma.eventVote.create({
        data: {
          eventId: event.id,
          participantId: myParticipant.id,
          slotStart: new Date(slotStart),
          // A pick is still one slot, so its range is one event long -- the
          // same rule the add_vote_slot_end migration backfilled with. Written
          // now so no vote saved from here on needs the contract migration's
          // repeat backfill. See EventVote.slotEnd in schema.prisma.
          slotEnd: new Date(new Date(slotStart).getTime() + event.durationMin * 60_000),
          rank: index + 1,
        },
      })
    ),
  ]);

  return NextResponse.json({ ok: true });
}
