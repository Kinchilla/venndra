import { notFound, redirect } from "next/navigation";
import { prisma } from "../../../lib/prisma";
import EventResults from "../../../components/EventResults";
import JoinPrompt from "../../../components/JoinPrompt";
import BackButton from "../../../components/BackButton";
import { currentUser } from "../../../lib/session";
import Link from "next/link";
import { availabilityView } from "../../../lib/availabilityView";

export default async function EventPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ justCreated?: string; view?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const sessionUser = await currentUser();
  if (!sessionUser) redirect(`/login?callbackUrl=/events/${params.id}`);

  const event = await prisma.event.findUnique({
    where: { id: params.id },
    include: { participants: true, creator: { select: { name: true } } },
  });
  if (!event) notFound();

  const userId = sessionUser.id;
  const isCreator = event.creatorId === userId;
  const myParticipant = event.participants.find((p) => p.email === sessionUser.email);
  if (!isCreator && !myParticipant) notFound();

  // writeCalendarSourceId is deliberately a loose id, not a Prisma relation
  // -- CalendarSource rows can be deleted out from under an old confirmed
  // event (e.g. the calendar was removed upstream), so a hard FK here would
  // risk breaking that existing behavior. Look the provider up separately.
  const writeCalendarProvider = event.writeCalendarSourceId
    ? (
        await prisma.calendarSource.findUnique({
          where: { id: event.writeCalendarSourceId },
          select: { connectedCalendar: { select: { provider: true } } },
        })
      )?.connectedCalendar.provider ?? null
    : null;

  const needsToJoin = !isCreator && myParticipant?.status === "INVITED";

  // Only when this event was just created by the form we're redirecting
  // from (see NewEventForm's justCreated=1) AND it's still SEARCHING --
  // matches exactly when "Edit this search" is offered elsewhere, so Back
  // here does the same redo-and-cancel-on-resubmit thing instead of a
  // duplicate event being left behind.
  const backToEditSearch = searchParams?.justCreated === "1" && isCreator && event.status === "SEARCHING";

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <BackButton fallbackHref="/events" href={backToEditSearch ? `/events/new?fromEvent=${event.id}` : undefined} />
      <p className="font-mono-tight text-xs uppercase tracking-widest text-teal">
        {isCreator ? "you're organizing" : `${event.creator.name ?? "Someone"} invited you`}
      </p>
      <h1 className="mt-2 font-display text-3xl font-semibold">{event.title}</h1>
      {event.location && <p className="mt-1 text-ink/60">{event.location}</p>}
      <p className="mt-1 text-sm text-ink/50">
        {event.durationMin >= 60 ? `${event.durationMin / 60} hr` : `${event.durationMin} min`} · {event.participants.length} invited
      </p>

      {/* Development only: switch results pages without editing the address.
          The link keeps any other query parameters (justCreated) -- a second
          "?" typed by hand silently turned `view` into part of their value.
          Never rendered in production, where AVAILABILITY_VIEW decides. */}
      {process.env.NODE_ENV !== "production" && event.status === "SEARCHING" && !needsToJoin && (
        <p className="mt-4 flex items-center gap-2 text-xs text-ink/40">
          <span>Dev view:</span>
          {(["slots", "windows"] as const).map((v) => {
            const current = availabilityView(searchParams?.view) === v;
            const query = new URLSearchParams(
              Object.entries(searchParams ?? {}).filter((e): e is [string, string] => typeof e[1] === "string")
            );
            query.set("view", v);
            return current ? (
              <span key={v} className="rounded-full bg-teal px-2 py-0.5 text-white">
                {v}
              </span>
            ) : (
              <Link key={v} href={`/events/${event.id}?${query}`} className="rounded-full border border-line px-2 py-0.5 hover:border-teal">
                {v}
              </Link>
            );
          })}
        </p>
      )}

      <div className="mt-8">
        {needsToJoin ? (
          <JoinPrompt eventId={event.id} />
        ) : (
          <EventResults
            eventId={event.id}
            isCreator={isCreator}
            status={event.status}
            confirmedStart={event.confirmedStart?.toISOString() ?? null}
            confirmedEnd={event.confirmedEnd?.toISOString() ?? null}
            votingEnabled={event.votingEnabled}
            votingMode={event.votingMode}
            writeCalendarProvider={writeCalendarProvider}
            organizerName={event.creator.name ?? "The organizer"}
            writeError={event.writeError}
            view={availabilityView(searchParams?.view)}
            durationMin={event.durationMin}
          />
        )}
      </div>
    </main>
  );
}
