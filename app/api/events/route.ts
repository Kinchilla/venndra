import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { fromZonedTime } from "date-fns-tz";
import { prisma } from "../../../lib/prisma";
import { validateAllFriends, validateNoPausedInvitees } from "../../../lib/friends";
import { emailListField } from "../../../lib/emailIdentity";
import { checkRateLimit } from "../../../lib/rateLimit";
import { weeklyHoursSchema } from "../../../lib/searchWindowSchema";
import { jsonBody } from "../../../lib/requestBody";
import { currentUser, unauthorized } from "../../../lib/session";
import { notifyUsers } from "../../../lib/notifications/send";
import { addedToEventEmail } from "../../../lib/notifications/templates";

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD");

const eventSchema = z
  .object({
    title: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    location: z.string().max(200).optional(),
    durationMin: z.number().int().min(5).max(1440),
    searchStart: dateOnly,
    searchEnd: dateOnly,
    timezone: z.string().min(1),
    filters: weeklyHoursSchema.default({}),
    minAttendees: z.number().int().min(1).optional(),
    votingEnabled: z.boolean().default(false),
    voteTopX: z.number().int().min(1).max(10).optional(),
    // Ranked (Borda) or unranked (one point per pick) -- #55. Defaulted so a
    // client that predates the field still gets today's behaviour.
    votingMode: z.enum(["RANKED", "UNRANKED"]).default("RANKED"),
    // emailListField normalises and de-duplicates (lib/emailIdentity) --
    // whoever's invited, including the creator if they chose to keep themselves in it
    emails: emailListField,
  })
  .refine((data) => data.searchEnd >= data.searchStart, {
    message: "End date can't be before the start date",
    path: ["searchEnd"],
  });

export async function GET() {
  const sessionUser = await currentUser();
  if (!sessionUser) return unauthorized();

  const userId = sessionUser.id;
  const userEmail = sessionUser.email;

  const events = await prisma.event.findMany({
    where: {
      OR: [{ creatorId: userId }, { participants: { some: { email: userEmail ?? "" } } }],
    },
    include: { participants: true, creator: { select: { name: true } } },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ events });
}

export async function POST(req: NextRequest) {
  const sessionUser = await currentUser();
  if (!sessionUser) return unauthorized();

  const parsed = eventSchema.safeParse(await jsonBody(req));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const userId = sessionUser.id;

  // An ordinary write-amplification guard, not a harassment one: event
  // invitations are in-app only, so a runaway loop here costs database rows
  // rather than messages. One event fans out to a participant row per
  // invitee, though, which is what makes it worth capping at all. Issue #41.
  const allowed = await checkRateLimit("event-create", userId, 10);
  if (!allowed) {
    return NextResponse.json({ error: "Too many events created — wait a moment and try again." }, { status: 429 });
  }

  // sessionUser.email, not a fresh User row (#30). Both routes that ask this
  // question next door read it off the session; this one re-queried, so one
  // question had two answers with no rule for which won.
  //
  // They cannot disagree, and that is worth stating rather than assuming.
  // lib/auth sets `session: { strategy: "database" }`, and under that strategy
  // NextAuth loads the Session row WITH its user on every request and rebuilds
  // sessionUser from that row -- it is not a cached token claim. So this is
  // the same value the findUnique returned, from the same read, one query
  // cheaper. (Checked in next-auth/core/routes/session.js, and lib/authAdapter
  // does not override getSessionAndUser.)
  //
  // Canonical, too: the adapter lowercases on write, so User.email is already
  // normalised by the time it reaches here. lib/emailIdentity.
  const creatorEmail = sessionUser.email;
  if (!creatorEmail) return NextResponse.json({ error: "Account has no email on file" }, { status: 400 });

  // Every invited email gets a participant row. If it already matches an
  // existing user with at least one connected calendar, mark them
  // CONNECTED immediately; otherwise they start as INVITED until they sign
  // in and connect a calendar via the join link. The creator is only
  // included if the client included them -- the "new event" form defaults
  // to pre-filling the creator's own email, but they're free to remove it.
  // Already normalised and de-duplicated by emailListField, so this is the
  // list of distinct people and nothing further has to collapse it. It used to
  // do its own `new Set` here; that moved into the schema when normalisation
  // arrived, since two capitalisations of one address are a duplicate that
  // only becomes visible after normalising, and every route taking a list of
  // invitees needs the same answer.
  const allEmails = parsed.data.emails;

  // A threshold higher than the number of people invited can never be met, so
  // the search would return zero slots forever with nothing on screen
  // explaining why. Checked here rather than only in the form because this is
  // the real invariant -- the form's `max` guards the spinner, but a value
  // typed before someone was removed, a stale tab, or a direct API call can
  // all still arrive with an impossible number. Note it counts allEmails
  // (deduplicated) rather than the raw list, so repeating an address can't
  // inflate the ceiling.
  if (parsed.data.minAttendees !== undefined && parsed.data.minAttendees > allEmails.length) {
    return NextResponse.json(
      {
        error: `Only ${allEmails.length} ${
          allEmails.length === 1 ? "person is" : "people are"
        } invited, so "at least ${parsed.data.minAttendees} free" can never match.`,
      },
      { status: 400 }
    );
  }

  // Every invited email (other than the creator's own) must belong to an
  // accepted friend -- the picker UI already only offers friends, but this
  // is the actual enforcement point, since a raw API request could
  // otherwise bypass the UI entirely.
  const friendError = await validateAllFriends(userId, creatorEmail, allEmails);
  // `code` lets callers (e.g. NewEventForm's fromEvent edit-resubmission
  // path) distinguish this specific failure from other 400s without
  // string-matching `error`, which is meant for a brand-new-event audience
  // ("invite") and reads oddly when what's actually happening is an edit
  // to an event whose participants were already on it.
  if (friendError) return NextResponse.json({ error: friendError, code: "not-friends" }, { status: 400 });

  // Same shape of check, one step further along: they're a friend, but
  // they've paused their account, so they're not taking new events. The
  // picker already greys these people out and refuses to submit, but this is
  // the real enforcement point -- a stale tab, a saved group applied before
  // they paused, or a raw API call all reach here otherwise. Its own `code`
  // for the same reason as not-friends: callers shouldn't have to
  // string-match to tell the two apart.
  const pausedError = await validateNoPausedInvitees(creatorEmail, allEmails);
  if (pausedError) return NextResponse.json({ error: pausedError, code: "paused" }, { status: 400 });

  const existingUsers = await prisma.user.findMany({
    where: { email: { in: allEmails } },
    include: { connectedCalendars: { where: { isEnabled: true }, take: 1 } },
  });
  const userByEmail = new Map(existingUsers.map((u) => [u.email!, u]));

  const { emails, searchStart, searchEnd, timezone, ...eventData } = parsed.data;

  const event = await prisma.event.create({
    data: {
      ...eventData,
      timezone,
      // stored as real UTC instants, anchored to midnight in the
      // creator's own timezone, matching how slot generation already
      // interprets day/time filters elsewhere in lib/availability.ts
      searchStart: fromZonedTime(`${searchStart}T00:00:00`, timezone),
      searchEnd: fromZonedTime(`${searchEnd}T00:00:00`, timezone),
      creatorId: userId,
      participants: {
        create: allEmails.map((email) => {
          const match = userByEmail.get(email);
          const isConnected = !!match && match.connectedCalendars.length > 0;
          return {
            email,
            userId: match?.id,
            status: isConnected ? "CONNECTED" : "INVITED",
          };
        }),
      },
    },
    include: { participants: true },
  });

  // Every invited email but the creator's own -- reusing the userByEmail
  // lookup already built above rather than re-querying. It's guaranteed to
  // resolve for every OTHER invitee: event creation requires them to already
  // be an accepted friend (validateAllFriends), and friending requires an
  // existing Venndra account, so there's no invited address here without a
  // matching user (see the memory on this -- it keeps coming up).
  const invitedUserIds = allEmails
    .filter((email) => email !== creatorEmail)
    .map((email) => userByEmail.get(email)?.id)
    .filter((id): id is string => !!id);
  await notifyUsers(invitedUserIds, "added_to_event", () => addedToEventEmail(sessionUser, { id: event.id, title: event.title }));

  return NextResponse.json({ event }, { status: 201 });
}
