import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "../../lib/prisma";
import { buttonClass } from "../../lib/buttonStyles";
import { displayName } from "../../lib/displayName";
import { asWeeklyHours } from "../../lib/searchWindow";
import BackButton from "../../components/BackButton";
import EventChip from "../../components/EventChip";
import ClearSectionButton from "../../components/ClearSectionButton";
import Paginated from "../../components/Paginated";
import CountBadge from "../../components/CountBadge";
import ConnectCalendarBanner from "../../components/ConnectCalendarBanner";
import DisplayNameBanner from "../../components/DisplayNameBanner";
import { currentUser } from "../../lib/session";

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

      <EventSection title="Confirmed" events={confirmed} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} />
      <EventSection title="Still deciding" events={inProgress} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} showCount />
      {past.length > 0 && (
        <EventSection title="Past" events={past} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} muted showClear />
      )}
      {cancelled.length > 0 && (
        <EventSection title="Cancelled" events={cancelled} userId={userId} isPast={isPast} writeProviderBySourceId={writeProviderBySourceId} muted showClear />
      )}
    </main>
  );
}

function EventSection({
  title,
  events,
  userId,
  isPast,
  writeProviderBySourceId,
  muted = false,
  showClear = false,
  showCount = false,
}: {
  title: string;
  events: any[];
  userId: string;
  isPast: (e: any) => boolean;
  writeProviderBySourceId: Map<string, string>;
  muted?: boolean;
  showClear?: boolean;
  /** Repeats the header's Events badge beside the heading, so the number up there has a visible destination. */
  showCount?: boolean;
}) {
  const myEventIds = events.filter((e) => e.creatorId === userId).map((e) => e.id);

  return (
    <section className="mt-10">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
          {title}
          {showCount && <CountBadge count={events.length} />}
        </h2>
        {showClear && <ClearSectionButton eventIds={myEventIds} />}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-2">
        <Paginated>
          {events.map((e) => (
            <div key={e.id} className={muted ? "opacity-60" : ""}>
              <EventChip
                event={{
                  id: e.id,
                  title: e.title,
                  organizerName: e.creatorId === userId ? "You" : displayName(e.creator),
                  isOrganizer: e.creatorId === userId,
                  creatorId: e.creatorId,
                  isPast: isPast(e),
                  status: e.status,
                  participants: e.participants.map((p: any) => ({
                    email: p.email,
                    userId: p.userId,
                    status: p.status,
                    name: p.user?.name ?? null,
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
          ))}
        </Paginated>
        {events.length === 0 && <p className="text-sm text-ink/50">Nothing here yet.</p>}
      </div>
    </section>
  );
}