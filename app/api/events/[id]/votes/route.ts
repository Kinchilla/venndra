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
        select: { slotStart: true, slotEnd: true, rank: true },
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
  // RANKED is Borda-count-style: a rank-1 pick is worth voteTopX points,
  // rank-2 worth voteTopX-1, ... down to 1 point for the lowest rank.
  // UNRANKED is approval-style: every pick is worth 1, so score is just
  // the vote count. Computed here rather than client-side so "most votes"
  // sorting has one definition of score regardless of mode (#55) -- and,
  // for windows, so lib/voteMatching only ever adds points up.
  const pointsFor = (rank: number) => (ranked ? voteTopX + 1 - rank : 1);
  const tally = [...bySlot.entries()].map(([slotStart, voters]) => ({
    slotStart,
    voteCount: voters.length,
    score: voters.reduce((sum, v) => sum + pointsFor(v.rank), 0),
    voters: voters.sort((a, b) => a.rank - b.rank),
  }));

  // A vote's range. slotEnd is optional until the contract migration; a
  // missing one is the one-slot range the backfill would have written.
  const endOf = (v: { slotStart: Date; slotEnd: Date | null }) =>
    v.slotEnd ?? new Date(v.slotStart.getTime() + event.durationMin * 60_000);

  return NextResponse.json({
    votingEnabled: event.votingEnabled,
    votingMode: event.votingMode,
    voteTopX: event.voteTopX,
    canVote: myParticipant?.status === "CONNECTED",
    myVotes: myVotes.map((v) => ({ slotStart: v.slotStart.toISOString(), rank: v.rank })),
    tally,
    // For the windows UI, alongside the slot fields above rather than
    // replacing them (an app-wide switch picks the UI; both must work). Every
    // vote as the range it was cast for, with its points, unaggregated:
    // lib/voteMatching decides which current window each one lands in, which
    // this route can't do without the availability route's calendar reads.
    votes: allVotes.map((v) => ({
      email: v.participant.email,
      start: v.slotStart.toISOString(),
      end: endOf(v).toISOString(),
      rank: v.rank,
      points: pointsFor(v.rank),
    })),
    myBallot: myVotes.map((v) => ({ start: v.slotStart.toISOString(), end: endOf(v).toISOString(), rank: v.rank })),
  });
}

const ballotSchema = z.object({
  // ordered: index 0 is the 1st choice, index 1 the 2nd, etc. Unranked
  // events send the same shape; the order is stored but never scored.
  //
  // Each pick is either a slot start (the slot UI) or a { start, end } range
  // (the windows UI). Both are accepted for as long as the app-wide switch
  // between the two UIs exists. A bare start means the one-slot range
  // [start, start + duration], exactly as before.
  picks: z
    .array(z.union([z.string().datetime(), z.object({ start: z.string().datetime(), end: z.string().datetime() })]))
    .max(10),
});

// A range longer than a day can't be a window -- windows never cross a
// search range, and those are times of day. Rejected rather than stored so a
// malformed client can't put nonsense on a ballot.
const MAX_RANGE_MS = 24 * 3600_000;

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
  const durationMs = event.durationMin * 60_000;
  const picks = parsed.data.picks.map((pick) =>
    typeof pick === "string"
      ? { start: new Date(pick), end: new Date(new Date(pick).getTime() + durationMs) }
      : { start: new Date(pick.start), end: new Date(pick.end) }
  );

  for (const { start, end } of picks) {
    const length = end.getTime() - start.getTime();
    if (length < durationMs) {
      return NextResponse.json({ error: "Each pick must be long enough to hold the event" }, { status: 400 });
    }
    if (length > MAX_RANGE_MS) {
      return NextResponse.json({ error: "Each pick must be shorter than a day" }, { status: 400 });
    }
  }

  // Compared by START alone, not by range: the database's unique key is still
  // (participant, slotStart) until the contract migration moves it to
  // (participant, slotStart, slotEnd). Two ranges sharing a start would pass a
  // range comparison and then fail that key with a 500. Until then, this
  // also means "everyone 1-4pm" and "without Eli 1-8pm" can't both be on one
  // ballot -- the contract migration ships with the windows UI to lift that.
  if (new Set(picks.map((p) => p.start.getTime())).size !== picks.length) {
    return NextResponse.json({ error: "Each slot can only appear once in your ballot" }, { status: 400 });
  }

  // Replace the whole ballot atomically -- simpler and safer than trying
  // to diff/patch individual rank changes.
  await prisma.$transaction([
    prisma.eventVote.deleteMany({ where: { participantId: myParticipant.id } }),
    ...picks.map(({ start, end }, index) =>
      prisma.eventVote.create({
        data: {
          eventId: event.id,
          participantId: myParticipant.id,
          slotStart: start,
          // Always written, so no vote saved from here on needs the contract
          // migration's repeat backfill. For a slot pick it's start +
          // duration, the same rule the add_vote_slot_end migration used.
          // See EventVote.slotEnd in schema.prisma.
          slotEnd: end,
          rank: index + 1,
        },
      })
    ),
  ]);

  return NextResponse.json({ ok: true });
}
