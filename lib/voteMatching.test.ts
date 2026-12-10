import { describe, it, expect } from "vitest";
import { buildWindows } from "./availabilityWindows";
import type { SlotParticipant, WeeklyHours } from "./availabilitySlots";
import type { BusyInterval } from "./calendar/google";
import { matchVotesToWindows, refreshedBallot, type VoteInput, type WindowLike } from "./voteMatching";

/** Saturday 12 December 2026, UTC wall-clock: at("13:00"). */
const at = (hm: string) => new Date(`2026-12-12T${hm}:00Z`);
const win = (start: string, end: string, people: number): WindowLike => ({
  start: at(start),
  end: at(end),
  free: Array.from({ length: people }),
});
const vote = (email: string, start: string, end: string, rank = 1, points = 1): VoteInput => ({
  email,
  start: at(start),
  end: at(end),
  rank,
  points,
});
const match = (windows: WindowLike[], votes: VoteInput[], durationMin = 120) =>
  matchVotesToWindows({ windows, votes, durationMin });

/**
 * The worked example from the design, built with the real buildWindows so the
 * matching is tested against windows as they will actually arrive. Five
 * people, 2-hour event, 10am-8pm; Dev busy until 1pm, Eli busy 4-5pm.
 *
 *   0: 10:00-16:00 without Dev
 *   1: 13:00-16:00 everyone
 *   2: 13:00-20:00 without Eli
 *   3: 17:00-20:00 everyone
 */
function saturday(busy: Record<string, BusyInterval[]> = {
  "dev@x.com": [{ start: at("08:00"), end: at("13:00"), tentative: false }],
  "eli@x.com": [{ start: at("16:00"), end: at("17:00"), tentative: false }],
}) {
  const people: SlotParticipant[] = ["ana", "ben", "cal", "dev", "eli"].map((n) => ({
    email: `${n}@x.com`,
    name: n,
    userId: `user-${n}`,
    status: "CONNECTED",
  }));
  return buildWindows({
    creatorTimezone: "UTC",
    filters: { sat: [["10:00", "20:00"]] } as WeeklyHours,
    durationMin: 120,
    searchStart: new Date("2026-12-12T00:00:00Z"),
    searchEnd: new Date("2026-12-12T00:00:00Z"),
    participants: people,
    busyByEmail: new Map(Object.entries(busy)),
    errorByEmail: new Map(),
    now: new Date("2000-01-01T00:00:00Z"),
  });
}

describe("which window a vote counts toward", () => {
  const windows = saturday();

  it("sanity: the fixture is the design's four windows", () => {
    expect(windows.map((w) => `${w.start.toISOString().slice(11, 16)}-${w.end.toISOString().slice(11, 16)} ${w.free.length}`)).toEqual([
      "10:00-16:00 4",
      "13:00-16:00 5",
      "13:00-20:00 4",
      "17:00-20:00 5",
    ]);
  });

  it("counts a vote toward the window it was cast for", () => {
    const { votes } = match(windows, [vote("a", "17:00", "20:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 3 }]);
  });

  // The tie-break the design leans on: "everyone 1-4pm" and "without Eli
  // 1-8pm" both overlap a 1-4pm vote by three hours.
  it("breaks an equal-overlap tie in favour of the bigger group", () => {
    const { votes } = match(windows, [vote("a", "13:00", "16:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 1 }]);
  });

  it("keeps a vote for the wider, smaller-group window where it was cast", () => {
    // 1-8pm overlaps "without Eli" by seven hours and each everyone-window by three.
    const { votes } = match(windows, [vote("a", "13:00", "20:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 2 }]);
  });

  it("prefers the most overlap even over a bigger group", () => {
    // 10am-4pm overlaps "without Dev" by six hours, "everyone 1-4pm" by three.
    const { votes } = match(windows, [vote("a", "10:00", "16:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 0 }]);
  });

  // Every vote cast before windows existed is a 2-hour slot. The backfill
  // turns each into exactly that range, and it must land somewhere sensible.
  it("places an old slot-shaped vote in the biggest group that contains it", () => {
    const { votes } = match(windows, [vote("a", "14:00", "16:00"), vote("b", "11:00", "13:00"), vote("c", "16:00", "18:00")]);
    expect(votes).toEqual([
      { status: "counted", windowIndex: 1 }, // inside everyone, without Dev and without Eli
      { status: "counted", windowIndex: 0 }, // only "without Dev" holds 11-1
      { status: "counted", windowIndex: 2 }, // straddles Eli's 4-5pm
    ]);
  });

  it("breaks a full tie (same overlap, same group size) in favour of the earlier window", () => {
    const { votes } = match([win("15:00", "18:00", 3), win("12:00", "15:00", 3)], [vote("a", "13:00", "17:00")]);
    // Overlaps each by two hours.
    expect(votes).toEqual([{ status: "counted", windowIndex: 1 }]);
  });
});

describe("windows that change after the vote", () => {
  it("follows a window that shrinks", () => {
    const { votes } = match([win("13:00", "15:30", 5)], [vote("a", "13:00", "16:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 0 }]);
  });

  it("follows a window that grows", () => {
    const { votes } = match([win("10:00", "16:00", 5)], [vote("a", "13:00", "16:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 0 }]);
  });

  it("still counts when the remaining overlap is exactly the event's length", () => {
    const { votes } = match([win("14:00", "18:00", 5)], [vote("a", "13:00", "16:00")]);
    expect(votes).toEqual([{ status: "counted", windowIndex: 0 }]);
  });

  it("marks a vote unavailable once the overlap is shorter than the event", () => {
    const { votes, windows } = match([win("14:15", "18:00", 5)], [vote("a", "13:00", "16:00", 1, 3)]);
    expect(votes).toEqual([{ status: "unavailable" }]);
    expect(windows[0]).toEqual({ score: 0, voteCount: 0, voters: [] });
  });

  it("marks a vote unavailable when its window has gone entirely", () => {
    const { votes } = match([win("17:00", "20:00", 5)], [vote("a", "10:00", "13:00")]);
    expect(votes).toEqual([{ status: "unavailable" }]);
  });

  it("marks every vote unavailable when there are no windows at all", () => {
    const { votes, windows } = match([], [vote("a", "10:00", "13:00"), vote("b", "17:00", "20:00")]);
    expect(votes).toEqual([{ status: "unavailable" }, { status: "unavailable" }]);
    expect(windows).toEqual([]);
  });

  // The design's merge case: Eli's 4-5pm clears, so "everyone 1-4pm" and
  // "everyone 5-8pm" become one window.
  it("counts only the higher-ranked of one voter's votes when their windows merge", () => {
    const merged = saturday({ "dev@x.com": [{ start: at("08:00"), end: at("13:00"), tentative: false }] });
    const everyone = merged.findIndex((w) => w.free.length === 5);
    expect(merged[everyone].start).toEqual(at("13:00"));
    expect(merged[everyone].end).toEqual(at("20:00"));

    const { votes, windows } = match(merged, [vote("a", "17:00", "20:00", 2, 2), vote("a", "13:00", "16:00", 1, 3)]);
    expect(votes).toEqual([
      { status: "merged", windowIndex: everyone, mergedIntoRank: 1 },
      { status: "counted", windowIndex: everyone },
    ]);
    expect(windows[everyone]).toEqual({ score: 3, voteCount: 1, voters: [{ email: "a", rank: 1, points: 3 }] });
  });
});

describe("tallies", () => {
  it("adds up different voters on the same window, best rank first", () => {
    const { windows } = match(
      [win("13:00", "16:00", 5)],
      [vote("a", "13:00", "16:00", 2, 2), vote("b", "13:00", "16:00", 1, 3), vote("c", "14:00", "16:00", 3, 1)]
    );
    expect(windows[0]).toEqual({
      score: 6,
      voteCount: 3,
      voters: [
        { email: "b", rank: 1, points: 3 },
        { email: "a", rank: 2, points: 2 },
        { email: "c", rank: 3, points: 1 },
      ],
    });
  });

  it("counts each vote once, even when windows nest around it", () => {
    const { windows } = match(saturday(), [vote("a", "14:00", "16:00", 1, 5)]);
    expect(windows.map((w) => w.score)).toEqual([0, 5, 0, 0]);
  });

  it("returns empty tallies for windows nobody voted for", () => {
    const { windows, votes } = match([win("10:00", "13:00", 2), win("17:00", "20:00", 2)], []);
    expect(votes).toEqual([]);
    expect(windows).toEqual([
      { score: 0, voteCount: 0, voters: [] },
      { score: 0, voteCount: 0, voters: [] },
    ]);
  });

  it("uses the points it is given rather than working them out from rank", () => {
    // Unranked events send 1 point for every pick, whatever its stored rank.
    const { windows } = match([win("13:00", "16:00", 5)], [vote("a", "13:00", "16:00", 4, 1)]);
    expect(windows[0].score).toBe(1);
  });
});

describe("refreshedBallot", () => {
  it("refreshes counted votes to their window's current range, in rank order", () => {
    const windows = [win("10:00", "16:00", 5), win("17:00", "19:30", 5)];
    const myVotes = [vote("a", "17:00", "20:00", 2), vote("a", "13:00", "16:00", 1)];
    const { votes: matches } = match(windows, myVotes);
    expect(refreshedBallot({ myVotes, matches, windows })).toEqual([
      { start: at("10:00"), end: at("16:00") },
      { start: at("17:00"), end: at("19:30") },
    ]);
  });

  it("keeps an unavailable vote exactly as it was cast", () => {
    const windows = [win("17:00", "20:00", 5)];
    const myVotes = [vote("a", "10:00", "13:00", 1), vote("a", "17:00", "20:00", 2)];
    const { votes: matches } = match(windows, myVotes);
    expect(refreshedBallot({ myVotes, matches, windows })).toEqual([
      { start: at("10:00"), end: at("13:00") },
      { start: at("17:00"), end: at("20:00") },
    ]);
  });

  it("keeps a merged vote as cast, so it can count again if the windows split", () => {
    const windows = [win("13:00", "20:00", 5)];
    const myVotes = [vote("a", "13:00", "16:00", 1), vote("a", "17:00", "20:00", 2)];
    const { votes: matches } = match(windows, myVotes);
    expect(refreshedBallot({ myVotes, matches, windows })).toEqual([
      { start: at("13:00"), end: at("20:00") },
      { start: at("17:00"), end: at("20:00") },
    ]);
  });

  // EventVote is unique on (participant, start, end), so this would fail the save.
  it("drops a lower-ranked entry that would duplicate a range already on the ballot", () => {
    const windows = [win("13:00", "20:00", 5)];
    // Rank 1 refreshes to 13-20; rank 2 was cast for 13-20 exactly and merged into it.
    const myVotes = [vote("a", "14:00", "16:00", 1), vote("a", "13:00", "20:00", 2)];
    const { votes: matches } = match(windows, myVotes);
    expect(matches[1]).toEqual({ status: "merged", windowIndex: 0, mergedIntoRank: 1 });
    expect(refreshedBallot({ myVotes, matches, windows })).toEqual([{ start: at("13:00"), end: at("20:00") }]);
  });
});
