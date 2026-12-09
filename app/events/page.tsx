import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "../../lib/prisma";
import { buttonClass } from "../../lib/buttonStyles";
import { displayName } from "../../lib/displayName";
import { asWeeklyHours } from "../../lib/searchWindow";
import BackButton from "../../components/BackButton";
import EventChip from "../../components/EventChip";
import ClearSectionButton from "../../components/ClearSectionButton";
import Search from "../../components/Search";
import SearchableSection from "../../components/SearchableSection";
import CountBadge from "../../components/CountBadge";
import ConnectCalendarBanner from "../../components/ConnectCalendarBanner";
import DisplayNameBanner from "../../components/DisplayNameBanner";
import { currentUser } from "../../lib/session";
import { loadRelations, type Relation } from "../../lib/friends";

export default async function EventsPage() {
  const sessionUser = await currentUser();
  if (!sessionUser) redirect("/login");
  const userId = sessionUser.id;
  const events = await prisma.event.findMany({
    where: { OR: [{ creatorId: userId }, { participants: { some: { email: sessionUser.email ?? "" } } }] },
    include: {
      participants: { include: { user: { select: { name: true } } } },
      creator: { select: { name: true, email: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  // writeCalendarSourceId is deliberately a loose id, not a Prisma relation
  // (see app/events/[id]/page.tsx for why) -- batch-look-up the provider
  // for every referenced write target in one query rather than one per event.
  const writeSourceIds = [...new Set(events.map((e) => e.writeCalendarSourceId).filter((id): id is string => !!id))];
  const writeSources = writeSourceIds.length
    ? await prisma.calendarSource.findMany({
        where: { id: { in: writeSourceIds } },
        select: { id: true, connectedCalendar: { select: { provider: true } } },
      })
    : [];
  const writeProviderBySourceId = new Map(writeSources.map((s) => [s.id, s.connectedCalendar.provider]));

  // Where the viewer stands with everyone on every chip, so each invitee row
  // can offer the right friend action (#32). One query for the whole page,
  // not one per event.
  const relations = await loadRelations(userId);
  const relationTo = (otherId: string | null): Relation =>
    otherId === null ? "none" : otherId === userId ? "self" : relations.get(otherId) ?? "none";

  const now = new Date();
  const isPast = (e: any) => e.confirmedEnd !== null && e.confirmedEnd < now;

  // Chronological, not alphabetical (#17) -- for events the meaningful axis
  // is when, not what they're called. Each section sorts on whichever date
  // actually orders it; the overall query's createdAt-desc order already
  // gives SEARCHING and Cancelled the right order by construction, but
  // Confirmed and Past need confirmedStart, sorted explicitly rather than
  // relied on.
  const confirmed = events
    .filter((e) => e.status === "CONFIRMED" && !isPast(e))
    .sort((a, b) => a.confirmedStart!.getTime() - b.confirmedStart!.getTime()); // soonest first
  const past = events
    .filter((e) => e.status === "CONFIRMED" && isPast(e))
    .sort((a, b) => b.confirmedStart!.getTime() - a.confirmedStart!.getTime()); // most recent first
  const inProgress = events.filter((e) => e.status === "SEARCHING"); // createdAt desc, from the query
  const cancelled = events.filter((e) => e.status === "CANCELLED"); // createdAt desc, from the query

  const total = confirmed.length + inProgress.length + past.length + cancelled.length;

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <BackButton fallbackHref="/" />
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Events</h1>
        <Link href="/events/new" className={buttonClass({ variant: "primary" })}>
          + New event
        </Link>
      </div>

      <ConnectCalendarBanner />

      <DisplayNameBanner />

      <Search placeholder="Search events…" total={total}>
        <EventSection title="Confirmed" events={confirmed} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} relationTo={relationTo} />
        <EventSection title="Still deciding" events={inProgress} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} relationTo={relationTo} showCount />
        {/* Rendered even when empty, and hidden by the section itself -- so
            that losing the last chip, or a Clear, collapses the section
            rather than the server dropping it between frames (#24). */}
        <EventSection title="Past" events={past} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} relationTo={relationTo} muted showClear collapseWhenEmpty />
        <EventSection title="Cancelled" events={cancelled} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} relationTo={relationTo} muted showClear collapseWhenEmpty />
      </Search>
    </main>
  );
}

function EventSection({
  title,
  events,
  userId,
  isPast,
  writeProviderBySourceId,
  relationTo,
  muted = false,
  showClear = false,
  showCount = false,
  collapseWhenEmpty = false,
}: {
  title: string;
  events: any[];
  userId: string;
  isPast: (e: any) => boolean;
  writeProviderBySourceId: Map<string, string>;
  relationTo: (otherId: string | null) => Relation;
  muted?: boolean;
  showClear?: boolean;
  /** Repeats the header's Events badge beside the heading, so the number up there has a visible destination. */
  showCount?: boolean;
  collapseWhenEmpty?: boolean;
}) {
  const myEventIds = events.filter((e) => e.creatorId === userId).map((e) => e.id);

  return (
    <SearchableSection
      title={title}
      titleExtra={showCount ? <CountBadge count={events.length} /> : undefined}
      headerAction={showClear ? <ClearSectionButton eventIds={myEventIds} /> : undefined}
      emptyText="Nothing here yet."
      collapseWhenEmpty={collapseWhenEmpty}
    >
      {events.map((e) => {
        const organizerName = e.creatorId === userId ? "You" : displayName(e.creator);
        // Not rendered by EventChip, but real data the organizer entered and
        // worth matching on -- the same call #26 settled for email on
        // /friends: searchable even where it isn't displayed.
        const participantNames = e.participants
          .map((p: any) => displayName({ name: p.user?.name ?? null, email: p.email }))
          .join(" ");
        const searchText = [e.title, e.location, e.description, organizerName, participantNames]
          .filter(Boolean)
          .join(" ");
        return (
          <div key={e.id} className={muted ? "opacity-60" : ""} data-search-text={searchText}>
            <EventChip
              event={{
                id: e.id,
                title: e.title,
                organizerName,
                isOrganizer: e.creatorId === userId,
                creatorId: e.creatorId,
                organizerRelation: relationTo(e.creatorId),
                isPast: isPast(e),
                status: e.status,
                participants: e.participants.map((p: any) => ({
                  email: p.email,
                  userId: p.userId,
                  status: p.status,
                  name: p.user?.name ?? null,
                  relation: relationTo(p.userId),
                })),
                durationMin: e.durationMin,
                searchStart: e.searchStart.toISOString(),
                searchEnd: e.searchEnd.toISOString(),
                filters: asWeeklyHours(e.filters) ?? {},
                minAttendees: e.minAttendees,
                confirmedStart: e.confirmedStart?.toISOString() ?? null,
                confirmedEnd: e.confirmedEnd?.toISOString() ?? null,
                writeCalendarProvider: e.writeCalendarSourceId ? writeProviderBySourceId.get(e.writeCalendarSourceId) ?? null : null,
                writeError: e.writeError,
              }}
            />
          </div>
        );
      })}
    </SearchableSection>
  );
}
