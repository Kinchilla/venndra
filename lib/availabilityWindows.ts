import type { BusyInterval } from "./calendar/google";
import { searchRanges, type SlotParticipant, type WeeklyHours } from "./availabilitySlots";

/**
 * Availability WINDOWS: the replacement for the 30-minute slot grid that
 * buildSlots produces. Not wired into any route or UI yet -- this is the pure
 * core, landed first with its tests so the rest can be built on top of it.
 *
 * WHY. With a 2-hour event and a 6-hour stretch where everyone is free, the
 * slot grid offers nine near-identical starts, and voting for 2:00 over 2:30
 * is a choice nobody actually cares about. What people care about is "some
 * time on Saturday afternoon". So instead of fixed-length slots, this reports
 * each whole stretch the event fits into.
 *
 * WHAT A WINDOW IS. The longest stretch of time during which one FIXED group
 * of people is all free, as long as the event fits inside it. Fixed is the
 * important word: it is what makes a label like "Sat 1-8pm, without Eli"
 * exact. Put the event anywhere in that stretch and that group can come. If
 * the group could change from one end to the other, no label would be true
 * for the whole window.
 *
 * WHICH WINDOWS ARE KEPT. Windows nest -- the more people you require, the
 * shorter the window -- so every subset of the participants has windows of
 * its own, and almost all of them are noise. A window is kept only if it
 * contains at least one start time at which its group is the BIGGEST group
 * that can come. "Ana, Ben and Cal are free 10am-8pm" is dropped when every
 * 2-hour start in that range already gets four people from some other window.
 *
 * That rule is also how they are found. For every candidate start t, the
 * people free for the whole of [t, t + duration] are exactly the best group
 * at t -- there is only ever one. Collect those groups, and for each one
 * widen [t, t + duration] outwards until a member's next busy interval stops
 * it. Every window found that way passes the rule by construction (it
 * contains the t it grew from), and no window that passes the rule is missed
 * (its qualifying t finds it).
 *
 * "FREE" MEANS WHAT IT MEANS IN Slot.availableCount: no busy AND no tentative
 * event. Tentative people are left out of the group, and reported among the
 * absent with their tentative intervals, so the UI can say "without Eli
 * (maybe)" and "maybe busy 4-5pm" without this function deciding the wording.
 * Invited-but-unconnected people and people whose calendar couldn't be read
 * are never in a group: we don't know they're free.
 *
 * THE 15-MINUTE GRID. Window edges are rounded inwards to quarter hours -- a
 * meeting ending at 2:45 opens a window at 3:00, one ending at 2:50 also opens
 * it at 3:00 -- by widening every busy interval outwards to the grid before
 * anything else happens. Candidate starts are quarter hours too. The grid is
 * taken on UTC epoch time, which is also the creator's local quarter-hour
 * grid: every real timezone offset is a whole number of quarter hours (India
 * +5:30, Nepal +5:45 and the Chatham Islands +12:45 included). A search range
 * that itself starts off-grid is rounded inwards the same way.
 *
 * WHAT THIS DOESN'T DO. Merge windows across two separate filter ranges on the
 * same day (a "09:00-12:00" and a "12:00-17:00" stay two ranges, as they do in
 * buildSlots); decide the "Everyone" label (the absent list says who's
 * missing and why -- the UI decides what counts as everyone); or filter by
 * minAttendees unless asked to.
 */

const QUARTER_MS = 15 * 60_000;
const floorQ = (ms: number) => Math.floor(ms / QUARTER_MS) * QUARTER_MS;
const ceilQ = (ms: number) => Math.ceil(ms / QUARTER_MS) * QUARTER_MS;

export type WindowConflict = {
  /** The raw calendar event's times, clipped to the window -- not grid-rounded. */
  start: Date;
  end: Date;
  tentative: boolean;
};

export type WindowAbsentee = {
  email: string;
  name: string | null; // null if they haven't connected an account under this email yet
  /**
   * Why they're not in this window's group:
   * - "busy": at least one hard (non-tentative) event inside the window
   * - "tentative": only tentative events inside the window
   * - "unknown": invited, hasn't connected a calendar
   * - "error": their calendar couldn't be read
   */
  status: "busy" | "tentative" | "unknown" | "error";
  /** The events that keep them out, clipped to the window. Empty for unknown and error. */
  conflicts: WindowConflict[];
};

export type AvailabilityWindow = {
  /** The calendar day this belongs to, as searchDays' noon-UTC anchor. */
  day: Date;
  start: Date;
  end: Date;
  /** The group: free for the whole window. Participant order is preserved. */
  free: { email: string; name: string | null }[];
  /** Everyone else, in participant order, with why. */
  absent: WindowAbsentee[];
  totalConnected: number; // how many participants have a calendar connected at all
};

type Snapped = { start: number; end: number };

export function buildWindows(params: {
  creatorTimezone: string;
  filters: WeeklyHours;
  durationMin: number;
  searchStart: Date;
  searchEnd: Date;
  participants: SlotParticipant[];
  busyByEmail: Map<string, BusyInterval[]>;
  errorByEmail: Map<string, boolean>;
  now: Date;
  /** Drop windows whose group is smaller than this. Defaults to 1: a window needs somebody. */
  minGroupSize?: number;
}): AvailabilityWindow[] {
  const { durationMin, participants, busyByEmail, errorByEmail, now } = params;
  const durationMs = durationMin * 60_000;
  const minGroupSize = Math.max(1, params.minGroupSize ?? 1);

  const isConnected = (p: SlotParticipant) => p.status === "CONNECTED" && !!p.userId;
  const totalConnected = participants.filter(isConnected).length;

  // The only people who can ever be in a group: connected, and readable.
  const eligible = participants.filter((p) => isConnected(p) && !errorByEmail.get(p.email));

  // Busy intervals widened outwards to the grid, once, up front. Zero-length
  // and inverted intervals are dropped: they can't overlap anything, and an
  // inverted one would otherwise widen into a real-looking block.
  const snappedByEmail = new Map<string, Snapped[]>();
  for (const p of eligible) {
    snappedByEmail.set(
      p.email,
      (busyByEmail.get(p.email) ?? [])
        .filter((b) => b.end.getTime() > b.start.getTime())
        .map((b) => ({ start: floorQ(b.start.getTime()), end: ceilQ(b.end.getTime()) }))
    );
  }

  // Strict on both ends, as in buildSlots: back-to-back is not a conflict.
  const freeThroughout = (email: string, a: number, b: number) =>
    !snappedByEmail.get(email)!.some((s) => s.start < b && a < s.end);

  const windows: AvailabilityWindow[] = [];

  for (const range of searchRanges(params)) {
    const lo = ceilQ(Math.max(range.start.getTime(), now.getTime()));
    const hi = floorQ(range.end.getTime());
    const seen = new Set<string>();

    for (let t = lo; t + durationMs <= hi; t += QUARTER_MS) {
      const group = eligible.filter((p) => freeThroughout(p.email, t, t + durationMs));
      if (group.length < minGroupSize) continue;

      // Widen to the nearest busy edge on each side, across the whole group.
      // Every member is free for all of [t, t + duration], so each of their
      // intervals lies wholly before t or wholly after t + duration.
      let start = lo;
      let end = hi;
      for (const p of group) {
        for (const s of snappedByEmail.get(p.email)!) {
          if (s.end <= t && s.end > start) start = s.end;
          if (s.start >= t + durationMs && s.start < end) end = s.start;
        }
      }

      const groupEmails = new Set(group.map((p) => p.email));
      const key = `${[...groupEmails].sort().join(",")}|${start}|${end}`;
      if (seen.has(key)) continue;
      seen.add(key);

      windows.push({
        day: range.day,
        start: new Date(start),
        end: new Date(end),
        free: group.map((p) => ({ email: p.email, name: p.name })),
        absent: participants
          .filter((p) => !groupEmails.has(p.email))
          .map((p) => absentee(p, start, end, busyByEmail, errorByEmail, isConnected)),
        totalConnected,
      });
    }
  }

  // Chronological; where two windows start together, the bigger group first,
  // then the longer window.
  return windows.sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      b.free.length - a.free.length ||
      b.end.getTime() - a.end.getTime()
  );
}

function absentee(
  p: SlotParticipant,
  start: number,
  end: number,
  busyByEmail: Map<string, BusyInterval[]>,
  errorByEmail: Map<string, boolean>,
  isConnected: (p: SlotParticipant) => boolean
): WindowAbsentee {
  if (!isConnected(p)) return { email: p.email, name: null, status: "unknown", conflicts: [] };
  if (errorByEmail.get(p.email)) return { email: p.email, name: p.name, status: "error", conflicts: [] };

  // Raw times rather than grid-rounded ones: "maybe busy 4:10-4:50pm" is what
  // their calendar says, and the rounding is only about where windows start.
  // A connected, readable person is only absent because something overlapped
  // a start inside this window, so this is never empty.
  const conflicts = (busyByEmail.get(p.email) ?? [])
    .filter((b) => b.start.getTime() < end && start < b.end.getTime())
    .map((b) => ({
      start: new Date(Math.max(b.start.getTime(), start)),
      end: new Date(Math.min(b.end.getTime(), end)),
      tentative: b.tentative,
    }))
    .sort((a, b) => a.start.getTime() - b.start.getTime());

  return {
    email: p.email,
    name: p.name,
    status: conflicts.some((c) => !c.tentative) ? "busy" : "tentative",
    conflicts,
  };
}
