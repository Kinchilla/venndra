/**
 * Which availability window does each vote count toward? The pure core of
 * window voting -- not wired into the votes route or EventResults yet.
 *
 * WHY THIS IS NEEDED AT ALL. Under the slot grid a vote could name its slot by
 * start time alone, because the grid always produced the same starts. Windows
 * aren't like that: they are recalculated from live calendars, so Saturday's
 * 1-4pm can become 1-3:30pm, or merge with 5-8pm into 1-8pm, or vanish,
 * between a vote being cast and the results being read. A stored vote can't
 * point at a window. It records the time range the voter saw, and this
 * function works out where that range has gone.
 *
 * A VOTE IS FOR A TIME, NOT A GROUP. Decided 2026-12-09: the vote records "this
 * time works for me", not "this time with these people". The group is
 * something Venndra calculates and it changes whenever a calendar does. (The
 * alternative -- a vote that goes invalid when its group changes -- was
 * rejected as invalidating votes far too often.)
 *
 * THE RULES.
 * 1. A vote can only count toward a window it overlaps by at least the event's
 *    length -- i.e. the event could actually be held in both. A vote with no
 *    such window is "unavailable".
 * 2. Of those, it counts toward the one it overlaps MOST. On a tie, the
 *    window with more people wins; then the earlier one. The group tie-break
 *    matters more than it looks: a vote for "everyone 1-4pm" overlaps
 *    "without Eli 1-8pm" by the same three hours, and belongs to the first.
 * 3. Each vote counts once. Counting it toward every window it touches would
 *    inflate whichever windows happen to nest around popular times.
 * 4. If two of one person's votes land on the same window -- usually because
 *    two windows merged -- only their higher-ranked vote counts. The other is
 *    "merged" and its points are dropped; the ballot can say "merged into your
 *    #1". Nothing is deleted: if the windows split again, both count again.
 *
 * POINTS ARRIVE ALREADY CALCULATED. The votes route owns the one definition of
 * score (#55: Borda points for ranked events, 1 per pick for unranked); this
 * function only adds them up. It never reads votingMode.
 */

export type VoteInput = {
  /** The voter: the join key with the participant list, as in the votes route today. */
  email: string;
  /** The range the voter saw when they voted. */
  start: Date;
  end: Date;
  /** 1 = first choice. */
  rank: number;
  /** As calculated by the votes route. */
  points: number;
};

export type WindowLike = { start: Date; end: Date; free: readonly unknown[] };

export type VoteMatch =
  | { status: "counted"; windowIndex: number }
  /** Same voter already has a higher-ranked vote on this window; `mergedIntoRank` is that vote's rank. */
  | { status: "merged"; windowIndex: number; mergedIntoRank: number }
  /** No current window overlaps it by at least the event's length. */
  | { status: "unavailable" };

export type WindowTally = {
  score: number;
  voteCount: number;
  /** Counted votes only, best rank first. */
  voters: { email: string; rank: number; points: number }[];
};

/**
 * @returns `windows` aligned with the input windows, and `votes` aligned with
 *   the input votes -- index i of each describes input i.
 */
export function matchVotesToWindows(params: {
  windows: readonly WindowLike[];
  votes: readonly VoteInput[];
  durationMin: number;
}): { windows: WindowTally[]; votes: VoteMatch[] } {
  const { windows, votes } = params;
  const durationMs = params.durationMin * 60_000;

  // Step 1: each vote's best window, ignoring the other votes entirely.
  const best: (number | null)[] = votes.map((v) => {
    let pick: number | null = null;
    let pickOverlap = -1;
    windows.forEach((w, i) => {
      const overlap = Math.min(v.end.getTime(), w.end.getTime()) - Math.max(v.start.getTime(), w.start.getTime());
      if (overlap < durationMs) return;
      if (pick === null || overlap > pickOverlap || (overlap === pickOverlap && beats(w, windows[pick]))) {
        pick = i;
        pickOverlap = overlap;
      }
    });
    return pick;
  });

  // Step 2: one vote per voter per window -- their best rank wins. Ranks are
  // compared, not input order, so this doesn't depend on how rows arrive.
  const winner = new Map<string, number>(); // `${email}|${windowIndex}` -> vote index
  votes.forEach((v, i) => {
    const w = best[i];
    if (w === null) return;
    const key = `${v.email}|${w}`;
    const current = winner.get(key);
    if (current === undefined || v.rank < votes[current].rank) winner.set(key, i);
  });

  const tallies: WindowTally[] = windows.map(() => ({ score: 0, voteCount: 0, voters: [] }));
  const matches: VoteMatch[] = votes.map((v, i) => {
    const w = best[i];
    if (w === null) return { status: "unavailable" };
    const kept = winner.get(`${v.email}|${w}`)!;
    if (kept !== i) return { status: "merged", windowIndex: w, mergedIntoRank: votes[kept].rank };
    tallies[w].score += v.points;
    tallies[w].voteCount += 1;
    tallies[w].voters.push({ email: v.email, rank: v.rank, points: v.points });
    return { status: "counted", windowIndex: w };
  });

  for (const t of tallies) t.voters.sort((a, b) => a.rank - b.rank);
  return { windows: tallies, votes: matches };
}

/** Tie-break between two windows a vote overlaps equally: more people, then earlier. */
function beats(a: WindowLike, b: WindowLike): boolean {
  if (a.free.length !== b.free.length) return a.free.length > b.free.length;
  return a.start.getTime() < b.start.getTime();
}

/**
 * The ranges to send when one person re-saves their ballot (after a rank
 * change, say), in rank order. The ballot route replaces the whole ballot, so
 * this is the moment stored ranges can catch up with where windows have moved.
 *
 * - "counted" votes are refreshed to their window's current range, so the
 *   stored vote stops drifting further from what's on screen.
 * - "merged" and "unavailable" votes keep the range they were cast with.
 *   Refreshing a merged vote would just duplicate the vote it merged into,
 *   and an unavailable one has no window to refresh to; kept as cast, either
 *   can come back to life if calendars change again.
 *
 * Two entries can still end up with the same range -- a merged vote cast for
 * exactly the range its partner has now been refreshed to. EventVote is unique
 * on (participant, start, end), so a duplicate would fail the save; the
 * lower-ranked one is dropped instead, which is no loss, since it was already
 * not being counted.
 *
 * @param myVotes this person's votes, with `matches` aligned to them -- i.e.
 *   the slice of matchVotesToWindows' input and output that belongs to them.
 */
export function refreshedBallot(params: {
  myVotes: readonly VoteInput[];
  matches: readonly VoteMatch[];
  windows: readonly WindowLike[];
}): { start: Date; end: Date }[] {
  const { myVotes, matches, windows } = params;
  const order = myVotes.map((_, i) => i).sort((a, b) => myVotes[a].rank - myVotes[b].rank);

  const seen = new Set<string>();
  const out: { start: Date; end: Date }[] = [];
  for (const i of order) {
    const m = matches[i];
    const range = m.status === "counted" ? windows[m.windowIndex] : myVotes[i];
    const key = `${range.start.getTime()}|${range.end.getTime()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ start: range.start, end: range.end });
  }
  return out;
}
