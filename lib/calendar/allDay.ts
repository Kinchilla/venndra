import { fromZonedTime } from "date-fns-tz";

/**
 * Turns an all-day event's civil dates into the instants it blocks (issue #51).
 *
 * An all-day event is a pair of dates, not a pair of instants: "2026-08-20"
 * means the whole of the 20th *wherever the calendar's owner is*, so the
 * midnight that starts it depends on whose timezone is asking. The owner's
 * own `User.timezone` governs -- not the organizer's, and not the server's
 * (UTC on Vercel), which is what every provider was silently falling back to.
 *
 * `endDate` is EXCLUSIVE, the way Google, iCalendar and Graph all express it:
 * a one-day event on the 20th is { start: "2026-08-20", end: "2026-08-21" }.
 * A missing or non-advancing end (an iCalendar VEVENT with a DATE start and no
 * DTEND, which RFC 5545 defines as lasting one day) is treated as one day.
 *
 * Whether "all-day + Busy" should really mean unavailable 00:00-24:00 is a
 * judgement call. It is the one taken here because the event has to have been
 * marked Busy to get this far: Google creates all-day events as Free by
 * default, so a Busy one is a deliberate statement, and it is how Google's own
 * free/busy treats them.
 */
export function allDayInterval(startDate: string, endDate: string | null | undefined, timeZone: string): { start: Date; end: Date } {
  const start = fromZonedTime(`${startDate}T00:00:00`, timeZone);
  const end = endDate && endDate > startDate
    ? fromZonedTime(`${endDate}T00:00:00`, timeZone)
    : fromZonedTime(`${nextDay(startDate)}T00:00:00`, timeZone);
  return { start, end };
}

/** "2026-08-31" -> "2026-09-01", by calendar arithmetic rather than adding 24h to an instant (which a DST change would break). */
function nextDay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
