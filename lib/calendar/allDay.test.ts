import { describe, expect, it } from "vitest";
import { allDayInterval } from "./allDay";

describe("allDayInterval (issue #51)", () => {
  it("blocks the owner's own midnight-to-midnight, not UTC's", () => {
    // Denver is UTC-6 in August (MDT).
    const { start, end } = allDayInterval("2026-08-20", "2026-08-21", "America/Denver");
    expect(start.toISOString()).toBe("2026-08-20T06:00:00.000Z");
    expect(end.toISOString()).toBe("2026-08-21T06:00:00.000Z");
  });

  it("places the same civil date differently for an owner east of UTC", () => {
    // Sydney is UTC+10 in August (AEST): their 20th starts on our 19th.
    const { start } = allDayInterval("2026-08-20", "2026-08-21", "Australia/Sydney");
    expect(start.toISOString()).toBe("2026-08-19T14:00:00.000Z");
  });

  it("spans multi-day events using the exclusive end date", () => {
    const { start, end } = allDayInterval("2026-08-20", "2026-08-23", "UTC");
    expect(end.getTime() - start.getTime()).toBe(3 * 24 * 60 * 60 * 1000);
  });

  it("treats a missing or non-advancing end as one day", () => {
    for (const endDate of [null, undefined, "2026-08-20", "2026-08-19"]) {
      const { start, end } = allDayInterval("2026-08-20", endDate, "UTC");
      expect(start.toISOString()).toBe("2026-08-20T00:00:00.000Z");
      expect(end.toISOString()).toBe("2026-08-21T00:00:00.000Z");
    }
  });

  it("rolls the implied end over month boundaries", () => {
    expect(allDayInterval("2026-08-31", null, "UTC").end.toISOString()).toBe("2026-09-01T00:00:00.000Z");
  });

  it("is a 23-hour day across a spring-forward DST change, not 24", () => {
    // US DST begins 2027-03-14.
    const { start, end } = allDayInterval("2027-03-14", "2027-03-15", "America/Denver");
    expect(end.getTime() - start.getTime()).toBe(23 * 60 * 60 * 1000);
  });
});
