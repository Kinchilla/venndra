import { describe, it, expect } from "vitest";
import { fromZonedTime } from "date-fns-tz";
import { buildRangeTimelines, buildWindows, type AvailabilityWindow, type RangeTimeline } from "./availabilityWindows";
import type { SlotParticipant, WeeklyHours } from "./availabilitySlots";
import type { BusyInterval } from "./calendar/google";

/**
 * Tests for buildWindows. As in availabilitySlots.test.ts, every input is
 * fixed, including `now`, so these say the same thing whenever they run.
 */

// Saturday 12 December 2026 -- the day the design was worked through on.
const SATURDAY = new Date("2026-12-12T00:00:00Z");
const LONG_AGO = new Date("2000-01-01T00:00:00Z");

const connected = (email: string, name = email.split("@")[0]): SlotParticipant => ({
  email,
  name,
  userId: `user-${email}`,
  status: "CONNECTED",
});
const invited = (email: string): SlotParticipant => ({ email, name: null, userId: null, status: "INVITED" });

/** A busy interval on Saturday, in UTC wall-clock: busy("13:00", "14:00"). */
const busy = (start: string, end: string, tentative = false): BusyInterval => ({
  start: new Date(`2026-12-12T${start}:00Z`),
  end: new Date(`2026-12-12T${end}:00Z`),
  tentative,
});

function run(over: Partial<Parameters<typeof buildWindows>[0]> = {}) {
  return buildWindows({
    creatorTimezone: "UTC",
    filters: { sat: [["10:00", "20:00"]] } as WeeklyHours,
    durationMin: 120,
    searchStart: SATURDAY,
    searchEnd: SATURDAY,
    participants: [connected("a@x.com")],
    busyByEmail: new Map(),
    errorByEmail: new Map(),
    now: LONG_AGO,
    ...over,
  });
}

/** A compact, readable summary: "13:00-16:00 a,b,c,d,e". */
const hhmm = (d: Date) => d.toISOString().slice(11, 16);
const summary = (w: AvailabilityWindow) => `${hhmm(w.start)}-${hhmm(w.end)} ${w.free.map((p) => p.name).join(",")}`;

describe("the worked example from the design", () => {
  // Five people, a 2-hour event, searching 10am-8pm. Dev is busy until 1pm,
  // Eli is busy 4-5pm, everyone else is free all day.
  const people = ["ana", "ben", "cal", "dev", "eli"].map((n) => connected(`${n}@x.com`, n));
  const windows = run({
    participants: people,
    busyByEmail: new Map([
      ["dev@x.com", [busy("08:00", "13:00")]],
      ["eli@x.com", [busy("16:00", "17:00")]],
    ]),
  });

  it("finds exactly the four windows the design describes", () => {
    expect(windows.map(summary)).toEqual([
      "10:00-16:00 ana,ben,cal,eli", // without Dev
      "13:00-16:00 ana,ben,cal,dev,eli", // everyone
      "13:00-20:00 ana,ben,cal,dev", // without Eli
      "17:00-20:00 ana,ben,cal,dev,eli", // everyone
    ]);
  });

  // Ana, Ben and Cal are free 10am-8pm, but every 2-hour start in that range
  // already gets four people from another window, so theirs adds nothing.
  it("drops the three-person window that never beats a bigger group", () => {
    expect(windows.some((w) => w.free.length === 3)).toBe(false);
  });

  it("says who is missing from each window, and why", () => {
    const withoutEli = windows.find((w) => summary(w) === "13:00-20:00 ana,ben,cal,dev")!;
    expect(withoutEli.absent).toEqual([
      {
        email: "eli@x.com",
        name: "eli",
        status: "busy",
        conflicts: [{ start: busy("16:00", "17:00").start, end: busy("16:00", "17:00").end, tentative: false }],
      },
    ]);
  });

  it("clips a missing person's conflicts to the window", () => {
    // Dev's event runs 8am-1pm; the window only starts at 10am.
    const withoutDev = windows.find((w) => summary(w) === "10:00-16:00 ana,ben,cal,eli")!;
    expect(withoutDev.absent[0].conflicts.map((c) => `${hhmm(c.start)}-${hhmm(c.end)}`)).toEqual(["10:00-13:00"]);
  });

  it("files every window under its calendar day", () => {
    expect(windows.every((w) => w.day.toISOString().slice(0, 10) === "2026-12-12")).toBe(true);
  });
});

describe("window boundaries", () => {
  it("reports the whole search range when nobody is busy", () => {
    expect(run().map(summary)).toEqual(["10:00-20:00 a"]);
  });

  it("keeps a window exactly as long as the event", () => {
    const windows = run({ busyByEmail: new Map([["a@x.com", [busy("10:00", "12:00"), busy("14:00", "20:00")]]]) });
    expect(windows.map(summary)).toEqual(["12:00-14:00 a"]);
  });

  it("drops a gap shorter than the event", () => {
    const windows = run({ busyByEmail: new Map([["a@x.com", [busy("10:00", "12:15"), busy("14:00", "20:00")]]]) });
    expect(windows).toHaveLength(0);
  });

  it("produces nothing when the event is longer than the search range", () => {
    expect(run({ durationMin: 601 })).toHaveLength(0);
  });

  it("does not shrink for an event that ends exactly as the range opens", () => {
    // Strict overlap, as in buildSlots: back-to-back is not a conflict.
    const windows = run({ busyByEmail: new Map([["a@x.com", [busy("09:00", "10:00"), busy("20:00", "21:00")]]]) });
    expect(windows.map(summary)).toEqual(["10:00-20:00 a"]);
  });

  it("keeps two filter ranges on the same day separate, even when they touch", () => {
    const windows = run({
      filters: { sat: [["10:00", "13:00"], ["13:00", "16:00"]] } as WeeklyHours,
    });
    expect(windows.map(summary)).toEqual(["10:00-13:00 a", "13:00-16:00 a"]);
  });

  it("produces nothing when nobody is free", () => {
    expect(run({ busyByEmail: new Map([["a@x.com", [busy("00:00", "23:59")]]]) })).toHaveLength(0);
  });

  it("ignores zero-length and inverted busy intervals", () => {
    const windows = run({
      busyByEmail: new Map([["a@x.com", [busy("12:00", "12:00"), busy("15:00", "14:00")]]]),
    });
    expect(windows.map(summary)).toEqual(["10:00-20:00 a"]);
  });
});

describe("the 15-minute grid", () => {
  it("rounds window edges inwards to the quarter hour", () => {
    // Busy until 12:50 opens the window at 13:00; busy from 18:10 closes it at 18:00.
    const windows = run({ busyByEmail: new Map([["a@x.com", [busy("10:00", "12:50"), busy("18:10", "20:00")]]]) });
    expect(windows.map(summary)).toEqual(["13:00-18:00 a"]);
  });

  it("leaves an edge alone when it is already on the grid", () => {
    const windows = run({ busyByEmail: new Map([["a@x.com", [busy("10:00", "12:45")]]]) });
    expect(windows.map(summary)).toEqual(["12:45-20:00 a"]);
  });

  it("reports a missing person's conflict at its real, unrounded times", () => {
    // "maybe busy 4:10-4:50pm" should match their calendar, not the grid.
    const windows = run({
      participants: [connected("a@x.com"), connected("b@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("16:10", "16:50", true)]]]),
    });
    const withoutB = windows.find((w) => w.free.length === 1)!;
    expect(withoutB.absent[0].conflicts.map((c) => `${hhmm(c.start)}-${hhmm(c.end)}`)).toEqual(["16:10-16:50"]);
  });

  it("rounds a search range that opens off the grid inwards", () => {
    const windows = run({ filters: { sat: [["10:05", "19:55"]] } as WeeklyHours });
    expect(windows.map(summary)).toEqual(["10:15-19:45 a"]);
  });

  it("lines up with local quarter hours in a half-hour timezone", () => {
    // India is UTC+5:30. Busy until 12:50 local should open the window at
    // 13:00 local, which is only true if the UTC grid is also the local one.
    const tz = "Asia/Kolkata";
    const local = (hm: string) => fromZonedTime(`2026-12-12T${hm}:00`, tz);
    const windows = run({
      creatorTimezone: tz,
      searchStart: fromZonedTime("2026-12-12T00:00:00", tz),
      searchEnd: fromZonedTime("2026-12-12T00:00:00", tz),
      busyByEmail: new Map([["a@x.com", [{ start: local("09:00"), end: local("12:50"), tentative: false }]]]),
    });
    expect(windows).toHaveLength(1);
    expect(windows[0].start.toISOString()).toBe(local("13:00").toISOString());
    expect(windows[0].end.toISOString()).toBe(local("20:00").toISOString());
  });
});

describe("now", () => {
  it("starts no window in the past, rounding up to the next quarter hour", () => {
    expect(run({ now: new Date("2026-12-12T11:05:00Z") }).map(summary)).toEqual(["11:15-20:00 a"]);
  });

  it("drops the day once too little of it is left", () => {
    expect(run({ now: new Date("2026-12-12T18:30:00Z") })).toHaveLength(0);
  });
});

describe("who counts as free", () => {
  it("leaves a tentative person out of the group, reported as tentative", () => {
    const windows = run({
      participants: [connected("a@x.com"), connected("b@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("16:00", "17:00", true)]]]),
    });
    expect(windows.map(summary)).toEqual(["10:00-16:00 a,b", "10:00-20:00 a", "17:00-20:00 a,b"]);
    const withoutB = windows.find((w) => summary(w) === "10:00-20:00 a")!;
    expect(withoutB.absent[0].status).toBe("tentative");
  });

  it("reports busy when a missing person has both busy and tentative events in the window", () => {
    const windows = run({
      participants: [connected("a@x.com"), connected("b@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("12:00", "13:00", true), busy("16:00", "17:00")]]]),
    });
    const withoutB = windows.find((w) => w.free.length === 1)!;
    expect(withoutB.absent[0].status).toBe("busy");
    expect(withoutB.absent[0].conflicts.map((c) => c.tentative)).toEqual([true, false]);
  });

  it("never puts an invited-but-unconnected person in a group", () => {
    const windows = run({ participants: [connected("a@x.com"), invited("b@x.com")] });
    expect(windows).toHaveLength(1);
    expect(windows[0].absent).toEqual([{ email: "b@x.com", name: null, status: "unknown", conflicts: [] }]);
    expect(windows[0].totalConnected).toBe(1);
  });

  it("treats a CONNECTED participant with no userId as not connected", () => {
    const windows = run({
      participants: [connected("a@x.com"), { email: "c@x.com", name: "C", userId: null, status: "CONNECTED" }],
    });
    expect(windows[0].absent[0]).toMatchObject({ email: "c@x.com", name: null, status: "unknown" });
  });

  it("never puts someone whose calendar couldn't be read in a group, even with busy data", () => {
    const windows = run({
      participants: [connected("a@x.com"), connected("b@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("12:00", "13:00")]]]),
      errorByEmail: new Map([["b@x.com", true]]),
    });
    expect(windows.map(summary)).toEqual(["10:00-20:00 a"]);
    expect(windows[0].absent[0]).toEqual({ email: "b@x.com", name: "b", status: "error", conflicts: [] });
  });

  it("drops windows whose group is smaller than minGroupSize", () => {
    const windows = run({
      participants: [connected("a@x.com"), connected("b@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("16:00", "17:00")]]]),
      minGroupSize: 2,
    });
    expect(windows.map(summary)).toEqual(["10:00-16:00 a,b", "17:00-20:00 a,b"]);
  });
});

describe("days and timezones", () => {
  it("files windows under each searched day", () => {
    const windows = run({
      searchEnd: new Date("2026-12-13T00:00:00Z"),
      filters: { sat: [["10:00", "14:00"]], sun: [["10:00", "14:00"]] } as WeeklyHours,
    });
    expect(windows.map((w) => w.day.toISOString().slice(0, 10))).toEqual(["2026-12-12", "2026-12-13"]);
  });

  it("uses the creator's day and hours east of UTC", () => {
    // Tokyo's midnight-on-the-12th is the 11th in UTC; reading the day off the
    // raw instant was the #49 bug, and buildWindows shares searchRanges with
    // buildSlots precisely so it can't come back here.
    const tz = "Asia/Tokyo";
    const windows = run({
      creatorTimezone: tz,
      searchStart: fromZonedTime("2026-12-12T00:00:00", tz),
      searchEnd: fromZonedTime("2026-12-12T00:00:00", tz),
    });
    expect(windows).toHaveLength(1);
    expect(windows[0].start.toISOString()).toBe(fromZonedTime("2026-12-12T10:00:00", tz).toISOString());
  });
});

/**
 * The two claims the design rests on, checked by brute force against a few
 * hundred random calendars rather than trusted:
 *
 *   1. Every window contains a start at which its group is the biggest group
 *      that can come (nothing redundant is shown).
 *   2. Every start at which anyone can come is covered by a window whose group
 *      is exactly the best group at that start (nothing is missed).
 *
 * Plus the definition itself: the group is free for the whole window, and the
 * window can't be stretched another quarter hour either way.
 *
 * The random generator is seeded, so a failure reproduces exactly.
 */
describe("properties, against random calendars", () => {
  function rng(seed: number) {
    return () => {
      seed = (seed * 1664525 + 1013904223) % 2 ** 32;
      return seed / 2 ** 32;
    };
  }

  const Q = 15 * 60_000;
  const RANGE_START = Date.parse("2026-12-12T10:00:00Z");
  const RANGE_END = Date.parse("2026-12-12T20:00:00Z");

  for (let trial = 0; trial < 300; trial++) {
    it(`holds for random calendar #${trial}`, () => {
      const rand = rng(trial + 1);
      const people = Array.from({ length: 2 + Math.floor(rand() * 5) }, (_, i) => connected(`p${i}@x.com`, `p${i}`));
      const durationMin = [30, 60, 90, 120, 180][Math.floor(rand() * 5)];

      // Off-grid on purpose: minutes are arbitrary, so the rounding is exercised too.
      const busyByEmail = new Map<string, BusyInterval[]>();
      for (const p of people) {
        const n = Math.floor(rand() * 4);
        busyByEmail.set(
          p.email,
          Array.from({ length: n }, () => {
            const s = RANGE_START - 3_600_000 + Math.floor(rand() * 12 * 60) * 60_000;
            return { start: new Date(s), end: new Date(s + (10 + Math.floor(rand() * 170)) * 60_000), tentative: rand() < 0.3 };
          })
        );
      }

      const windows = run({ participants: people, busyByEmail, durationMin });
      const d = durationMin * 60_000;

      // Independent oracle: rounded busy blocks, and "who can come at t".
      const blocks = new Map(
        people.map((p) => [
          p.email,
          busyByEmail.get(p.email)!.map((b) => ({
            s: Math.floor(b.start.getTime() / Q) * Q,
            e: Math.ceil(b.end.getTime() / Q) * Q,
          })),
        ])
      );
      const freeOn = (email: string, a: number, b: number) => !blocks.get(email)!.some((x) => x.s < b && a < x.e);
      const best = (t: number) => people.filter((p) => freeOn(p.email, t, t + d)).map((p) => p.email).join(",");
      const groupOf = (w: AvailabilityWindow) => w.free.map((p) => p.email).join(",");

      for (const w of windows) {
        const ws = w.start.getTime();
        const we = w.end.getTime();
        const g = w.free.map((p) => p.email);

        // Definition: the group is free throughout, and the window is maximal.
        expect(g.every((e) => freeOn(e, ws, we)), summary(w)).toBe(true);
        expect(ws === RANGE_START || !g.every((e) => freeOn(e, ws - Q, we)), `${summary(w)} could start earlier`).toBe(true);
        expect(we === RANGE_END || !g.every((e) => freeOn(e, ws, we + Q)), `${summary(w)} could end later`).toBe(true);

        // Claim 1.
        let justified = false;
        for (let t = ws; t + d <= we; t += Q) if (best(t) === groupOf(w)) justified = true;
        expect(justified, `${summary(w)} is never the best group available`).toBe(true);
      }

      // Claim 2.
      for (let t = RANGE_START; t + d <= RANGE_END; t += Q) {
        const b = best(t);
        if (!b) continue;
        const covered = windows.some((w) => groupOf(w) === b && w.start.getTime() <= t && t + d <= w.end.getTime());
        expect(covered, `start ${new Date(t).toISOString()} (best: ${b}) has no window`).toBe(true);
      }

      // Timelines: the count over every quarter hour matches brute force,
      // and segments tile the range with no gaps.
      const [tl] = buildRangeTimelines({
        creatorTimezone: "UTC",
        filters: { sat: [["10:00", "20:00"]] } as WeeklyHours,
        searchStart: SATURDAY,
        searchEnd: SATURDAY,
        participants: people,
        busyByEmail,
        errorByEmail: new Map(),
        now: LONG_AGO,
      });
      expect(tl.segments[0].start.getTime()).toBe(RANGE_START);
      expect(tl.segments[tl.segments.length - 1].end.getTime()).toBe(RANGE_END);
      for (let i = 1; i < tl.segments.length; i++) {
        expect(tl.segments[i].start.getTime()).toBe(tl.segments[i - 1].end.getTime());
        expect(tl.segments[i].free).not.toBe(tl.segments[i - 1].free); // merged
      }
      for (let t = RANGE_START; t < RANGE_END; t += Q) {
        const seg = tl.segments.find((x) => x.start.getTime() <= t && t < x.end.getTime())!;
        expect(seg.free, new Date(t).toISOString()).toBe(people.filter((p) => freeOn(p.email, t, t + Q)).length);
      }

      // No duplicates.
      const keys = windows.map((w) => `${groupOf(w)}|${w.start.getTime()}|${w.end.getTime()}`);
      expect(new Set(keys).size).toBe(keys.length);
    });
  }
});

describe("buildRangeTimelines", () => {
  function timelines(over: Partial<Parameters<typeof buildRangeTimelines>[0]> = {}) {
    return buildRangeTimelines({
      creatorTimezone: "UTC",
      filters: { sat: [["10:00", "20:00"]] } as WeeklyHours,
      searchStart: SATURDAY,
      searchEnd: SATURDAY,
      participants: [connected("a@x.com")],
      busyByEmail: new Map(),
      errorByEmail: new Map(),
      now: LONG_AGO,
      ...over,
    });
  }
  const segs = (t: RangeTimeline) => t.segments.map((s) => `${hhmm(s.start)}-${hhmm(s.end)} ${s.free}`);

  it("shades the design's Saturday the way the mockup does", () => {
    const [t] = timelines({
      participants: ["ana", "ben", "cal", "dev", "eli"].map((n) => connected(`${n}@x.com`, n)),
      busyByEmail: new Map([
        ["dev@x.com", [busy("08:00", "13:00")]],
        ["eli@x.com", [busy("16:00", "17:00")]],
      ]),
    });
    expect(segs(t)).toEqual(["10:00-13:00 4", "13:00-16:00 5", "16:00-17:00 4", "17:00-20:00 5"]);
  });

  it("returns the range as searched, for the strip's edges", () => {
    const [t] = timelines();
    expect(t.start).toEqual(busy("10:00", "20:00").start);
    expect(t.end).toEqual(busy("10:00", "20:00").end);
    expect(t.day.toISOString().slice(0, 10)).toBe("2026-12-12");
  });

  it("merges stretches where the count doesn't change", () => {
    // Two back-to-back busy blocks for the same person: one zero-count stretch.
    const [t] = timelines({ busyByEmail: new Map([["a@x.com", [busy("12:00", "13:00"), busy("13:00", "14:00")]]]) });
    expect(segs(t)).toEqual(["10:00-12:00 1", "12:00-14:00 0", "14:00-20:00 1"]);
  });

  it("rounds busy edges outwards to the grid, matching the windows", () => {
    const [t] = timelines({ busyByEmail: new Map([["a@x.com", [busy("12:10", "12:50")]]]) });
    expect(segs(t)).toEqual(["10:00-12:00 1", "12:00-13:00 0", "13:00-20:00 1"]);
  });

  it("counts only free people: tentative, invited and unreadable are left out", () => {
    const [t] = timelines({
      participants: [connected("a@x.com"), connected("b@x.com"), invited("c@x.com"), connected("d@x.com")],
      busyByEmail: new Map([["b@x.com", [busy("12:00", "13:00", true)]]]),
      errorByEmail: new Map([["d@x.com", true]]),
    });
    expect(segs(t)).toEqual(["10:00-12:00 2", "12:00-13:00 1", "13:00-20:00 2"]);
  });

  it("starts the segments at now, while keeping the range's own start", () => {
    const [t] = timelines({ now: new Date("2026-12-12T11:05:00Z") });
    expect(segs(t)).toEqual(["11:15-20:00 1"]);
    expect(hhmm(t.start)).toBe("10:00");
  });

  it("still returns a range that has fully passed, with no segments", () => {
    const [t] = timelines({ now: new Date("2026-12-12T21:00:00Z") });
    expect(t.segments).toEqual([]);
  });

  it("returns a range even when nobody is free in it at all", () => {
    const [t] = timelines({ busyByEmail: new Map([["a@x.com", [busy("00:00", "23:59")]]]) });
    expect(segs(t)).toEqual(["10:00-20:00 0"]);
  });

  it("returns one timeline per range, so a day with two ranges gets two strips", () => {
    const t = timelines({ filters: { sat: [["09:00", "12:00"], ["18:00", "22:00"]] } as WeeklyHours });
    expect(t.map(segs)).toEqual([["09:00-12:00 1"], ["18:00-22:00 1"]]);
  });
});
