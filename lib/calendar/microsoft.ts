import { Client } from "@microsoft/microsoft-graph-client";
import { prisma } from "../prisma";
import { DeadGrantError, markAccountAuthFailed } from "./authHealth";
import type { BusyInterval, CalendarListing } from "./google";
import { allDayInterval } from "./allDay";

async function getValidAccessToken(accountId: string): Promise<string> {
  const account = await prisma.account.findUnique({ where: { id: accountId } });
  if (!account?.access_token) throw new Error("Microsoft account not connected");

  const isExpired = account.expires_at ? account.expires_at * 1000 < Date.now() + 60_000 : false;
  if (!isExpired) return account.access_token;

  const tenant = process.env.MICROSOFT_TENANT_ID ?? "common";
  const resp = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID!,
      client_secret: process.env.MICROSOFT_CLIENT_SECRET!,
      grant_type: "refresh_token",
      refresh_token: account.refresh_token!,
      scope: "openid email profile offline_access Calendars.ReadWrite",
    }),
  });

  const tokens = await resp.json();
  if (!resp.ok) {
    const message = `Microsoft token refresh failed: ${JSON.stringify(tokens)}`;

    // Same OAuth2 error name as Google's, but reached without gaxios, so
    // isDeadGrantError's response shape never matches it. Flagging the account
    // is only half of what this case owes its callers: this throw escapes the
    // whole module (it happens before the per-calendar loop, unlike Google's),
    // so it also has to carry the classification out with it, or the catch in
    // lib/availability.ts reports an expected reconnect as an application
    // error. Everything else from this endpoint is transient and stays
    // unflagged.
    if (tokens?.error === "invalid_grant") {
      await markAccountAuthFailed(accountId);
      throw new DeadGrantError(message);
    }

    throw new Error(message);
  }

  await prisma.account.update({
    where: { id: accountId },
    data: {
      access_token: tokens.access_token,
      expires_at: Math.floor(Date.now() / 1000) + tokens.expires_in,
      refresh_token: tokens.refresh_token ?? account.refresh_token,
    },
  });

  return tokens.access_token;
}

async function getGraphClient(accountId: string) {
  const token = await getValidAccessToken(accountId);
  return Client.init({ authProvider: (done) => done(null, token) });
}

/** Lists every calendar visible in this Microsoft account (default, shared, holidays, etc). */
export async function listMicrosoftCalendars(accountId: string): Promise<CalendarListing[]> {
  const client = await getGraphClient(accountId);
  const res = await client.api("/me/calendars").get();
  return (res.value ?? []).map((c: any) => ({
    externalId: c.id,
    label: c.name,
    isPrimary: c.isDefaultCalendar === true,
  }));
}

/**
 * Returns busy intervals across the given set of calendars, using
 * calendarView (rather than getSchedule) because getSchedule only works
 * against the account's default mailbox calendar and can't be scoped to a
 * specific subset of a user's own calendars. calendarView conveniently
 * exposes `showAs` per event, which already distinguishes tentative.
 *
 * All-day events come back as midnight-to-midnight in whatever zone the
 * Prefer header asks for -- UTC here -- so taken literally a Denver user's
 * all-day Tuesday blocked Monday 6pm to Tuesday 6pm. For those, only the date
 * part is kept and re-placed in the owner's own timezone (issue #51).
 */
export async function getMicrosoftBusyIntervals(
  accountId: string,
  calendarIds: string[],
  timeMin: Date,
  timeMax: Date,
  ownerTimezone: string
): Promise<{ intervals: BusyInterval[]; hasError: boolean }> {
  const client = await getGraphClient(accountId);
  let hasError = false;

  const results = await Promise.all(
    calendarIds.map(async (calendarId) => {
      try {
        const res = await client
          .api(`/me/calendars/${calendarId}/calendarView`)
          .query({ startDateTime: timeMin.toISOString(), endDateTime: timeMax.toISOString() })
          .header("Prefer", 'outlook.timezone="UTC"')
          .top(250)
          .get();

        return (res.value ?? [])
          .filter((e: any) => e.showAs === "busy" || e.showAs === "tentative" || e.showAs === "oof")
          .map((e: any) => ({
            ...(e.isAllDay
              ? allDayInterval(e.start.dateTime.slice(0, 10), e.end.dateTime.slice(0, 10), ownerTimezone)
              : { start: new Date(e.start.dateTime + "Z"), end: new Date(e.end.dateTime + "Z") }),
            tentative: e.showAs === "tentative",
          }));
      } catch (err) {
        console.error(`Failed to read Microsoft calendar ${calendarId}:`, err);
        hasError = true;
        return [];
      }
    })
  );

  return { intervals: results.flat(), hasError };
}

/** Creates an event on a specific calendar in this account and invites the given attendees. */
export async function createMicrosoftEvent(
  accountId: string,
  calendarId: string,
  opts: { title: string; description?: string; location?: string; start: Date; end: Date; attendeeEmails: string[] }
): Promise<string> {
  const client = await getGraphClient(accountId);

  const res = await client.api(`/me/calendars/${calendarId}/events`).post({
    subject: opts.title,
    body: { contentType: "text", content: opts.description ?? "" },
    location: opts.location ? { displayName: opts.location } : undefined,
    start: { dateTime: opts.start.toISOString(), timeZone: "UTC" },
    end: { dateTime: opts.end.toISOString(), timeZone: "UTC" },
    attendees: opts.attendeeEmails.map((email) => ({ emailAddress: { address: email }, type: "required" })),
  });

  return res.id;
}

/**
 * Moves an existing event to a new time. Graph event ids are unique across
 * the whole mailbox, so /me/events/{id} works regardless of which calendar
 * it lives on -- no need to re-specify calendarId here.
 */
export async function updateMicrosoftEventTime(
  accountId: string,
  eventId: string,
  opts: { start: Date; end: Date }
): Promise<void> {
  const client = await getGraphClient(accountId);
  await client.api(`/me/events/${eventId}`).patch({
    start: { dateTime: opts.start.toISOString(), timeZone: "UTC" },
    end: { dateTime: opts.end.toISOString(), timeZone: "UTC" },
  });
}

/** Cancels the event; Graph automatically emails every attendee a cancellation notice. */
export async function deleteMicrosoftEvent(accountId: string, eventId: string): Promise<void> {
  const client = await getGraphClient(accountId);
  await client.api(`/me/events/${eventId}`).delete();
}

/**
 * Removes a single attendee from an existing event without cancelling it for
 * everyone else. Same reasoning as removeGoogleAttendee: Graph has no
 * dedicated per-attendee removal endpoint, so this fetches the current
 * attendee list, filters out the departing person, and patches it back.
 * Graph event ids are unique across the whole mailbox (same as
 * updateMicrosoftEventTime above), so no calendarId is needed here either.
 */
export async function removeMicrosoftAttendee(
  accountId: string,
  eventId: string,
  attendeeEmail: string
): Promise<void> {
  const client = await getGraphClient(accountId);
  const existing = await client.api(`/me/events/${eventId}`).select("attendees").get();
  const attendees = (existing.attendees ?? []).filter(
    (a: any) => a.emailAddress?.address?.toLowerCase() !== attendeeEmail.toLowerCase()
  );
  await client.api(`/me/events/${eventId}`).patch({ attendees });
}
