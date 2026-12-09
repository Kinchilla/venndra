"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useClientValue } from "../hooks/useClientValue";
import { usePendingAction } from "../hooks/usePendingAction";
import { useTimeFormat } from "../hooks/useTimeFormat";
import { formatDate, formatTime, type TimeFormat } from "../lib/timeFormat";
import type { WeeklyHours } from "../lib/searchWindow";
import { buttonClass } from "../lib/buttonStyles";
import { displayName } from "../lib/displayName";
import { apiErrorMessage } from "../lib/apiError";
// Type-only: erased at build, so lib/friends' prisma import never reaches the
// client bundle.
import type { Relation } from "../lib/friends";
import SessionEndedNotice from "./SessionEndedNotice";

type Participant = {
  email: string;
  userId: string | null;
  status: "INVITED" | "CONNECTED";
  name: string | null;
  /** The viewer's standing with this person -- drives the row's friend action (#32). */
  relation: Relation;
};
// The reassign picker, which only the organizer can open. `email` survives
// issue #6's sweep here because it isn't a disclosure: every candidate is
// someone the organizer personally invited, from addresses they already had.
// It's the React key for a candidate with no user row, and displayName's
// fallback for the same case.
type Candidate = {
  userId: string | null;
  name: string | null;
  email: string;
  eligible: boolean;
  reason: "not-joined" | "no-write-target" | null;
  provider: string | null;
};
type EventChipData = {
  id: string;
  title: string;
  organizerName: string;
  isOrganizer: boolean;
  creatorId: string;
  organizerRelation: Relation;
  isPast: boolean;
  status: string;
  participants: Participant[];
  durationMin: number;
  searchStart: string; // ISO string, not a Date -- see note above
  searchEnd: string;
  filters: WeeklyHours;
  minAttendees: number | null;
  confirmedStart: string | null;
  confirmedEnd: string | null;
  writeCalendarProvider: string | null;
  writeError: string | null;
};

const DAY_LABELS: Record<string, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };
const DAY_ORDER = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

function formatDateRange(startIso: string, endIso: string): string {
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  return `${new Date(startIso).toLocaleDateString(undefined, opts)} – ${new Date(endIso).toLocaleDateString(undefined, opts)}`;
}

// Both halves come from lib/timeFormat now, which is the point of #30's change
// here: this used to call toLocaleTimeString with no `hour12`, so a chip showed
// the browser's default clock while the same event on /events/[id] showed the
// one the user had actually chosen.
function formatConfirmed(startIso: string, endIso: string, format: TimeFormat): string {
  return `${formatDate(startIso)} · ${formatTime(startIso, format)} – ${formatTime(endIso, format)}`;
}

// Collapses days sharing the same window back into groups, e.g. "Mon, Tue,
// Wed: 18:00–22:00" -- mirrors how FiltersBuilder builds these in the first place.
function formatFilters(filters: WeeklyHours): string {
  const byWindow = new Map<string, string[]>();
  for (const day of DAY_ORDER) {
    for (const [start, end] of filters[day] ?? []) {
      const key = `${start}-${end}`;
      if (!byWindow.has(key)) byWindow.set(key, []);
      byWindow.get(key)!.push(DAY_LABELS[day]);
    }
  }
  if (byWindow.size === 0) return "Any day, any time";
  return [...byWindow.entries()].map(([key, days]) => `${days.join(", ")}: ${key.replace("-", "–")}`).join(" · ");
}

export default function EventChip({ event }: { event: EventChipData }) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  // Cancel, leave, reschedule, delete and transfer all end with this chip
  // being rebuilt or removed by the refreshed list, so the buttons stay
  // inactive until that lands rather than until the fetch resolves -- see
  // hooks/usePendingAction. Loading the transfer candidates is the one action
  // here that isn't a mutation, and it `release()`s instead: its result lands
  // in this component's own state, in the same render that re-enables things.
  const { pending, busy, begin, release, commit } =
    usePendingAction<"cancel" | "reopen" | "leave" | "loadCandidates" | "reassign">();
  // Read only -- the toggle that sets this lives on the event page. Before #30
  // this chip had no idea the preference existed.
  const [timeFormat] = useTimeFormat();
  const [actionError, setActionError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  // Separate from actionError -- lives and dies with the picker itself
  // (rendered inside ReassignPicker, reset whenever the picker opens or
  // closes) rather than in the chip's general error slot, which would
  // otherwise keep a failed-transfer message visible even after collapsing
  // the picker that caused it.
  const [pickerError, setPickerError] = useState<string | null>(null);
  // Which candidate's "Make organizer" button is mid-request -- lets the
  // picker grey out only that one row rather than every row, even though
  // every button in the picker is functionally inert while this is set.
  const [reassigningUserId, setReassigningUserId] = useState<string | null>(null);

  // Knowable instantly from the already-widened participants prop -- no
  // need to hit reassign-candidates just to find out the event is solo.
  const hasOtherParticipants = event.participants.some((p) => p.userId !== event.creatorId);

  async function handleCancel() {
    // Checks event.status directly rather than hedging with an "if it's
    // already confirmed" clause in the dialog text itself -- Venndra always
    // knows which state the event is in, so there's no reason to make the
    // person reading the dialog do that conditional reasoning themselves.
    const transferSuggestion = hasOtherParticipants
      ? " If you want to leave it yourself while keeping it intact for everyone else, you can transfer the organizer role and then leave it."
      : "";
    let cancelConfirmText: string;
    if (event.status === "SEARCHING") {
      cancelConfirmText = `Cancel this search? This will delete it for everyone.${transferSuggestion}`;
    } else if (event.writeCalendarProvider === "APPLE_CALDAV") {
      // Apple write-back never sends real invites, so there's no
      // cancellation notice to send either -- it's only ever removed from
      // the organizer's own Apple calendar. Same reasoning as the
      // leave-confirmation text below.
      cancelConfirmText = `Cancel this event? It'll be removed from the organizer's Apple Calendar, but since iCloud doesn't support automatic invites, other attendees won't get a cancellation notice.${transferSuggestion}`;
    } else {
      cancelConfirmText = `Cancel this event? This will delete it for everyone -- everyone gets a cancellation notice on their calendar.${transferSuggestion}`;
    }
    if (!confirm(cancelConfirmText)) return;
    begin("cancel");
    setActionError(null);
    const res = await fetch(`/api/events/${event.id}/cancel`, { method: "POST" });
    if (res.ok) {
      commit(() => router.refresh());
    } else {
      release();
      setActionError(await apiErrorMessage(res, "Couldn't cancel this event."));
    }
  }

  async function handleLeave() {
  // Apple write-back never sends a real invite -- the organizer has to add
  // people manually if they want to (see the manual-invite note elsewhere
  // on this chip). So unlike Google/Microsoft, Venndra has no way to know
  // or control whether this ever ended up on the leaving person's own
  // calendar, and can't remove it either way -- the usual "will disappear
  // from your personal calendar" claim would be misleading here.
  const leaveConfirmText =
    event.status === "CONFIRMED" && event.writeCalendarProvider === "APPLE_CALDAV"
      ? "Leave this event? You'll be removed from the attendee list here in Venndra. If you added this event to your personal calendar, you may wish to delete that as well, since iCloud doesn't support automatic invite updates."
      : "Leave this event? You'll be removed from the attendee list, and this will disappear from your Venndra events and personal calendar.";
  if (!confirm(leaveConfirmText)) return;
  begin("leave");
  setActionError(null);
  const res = await fetch(`/api/events/${event.id}/leave`, { method: "POST" });
  if (res.ok) {
    commit(() => router.refresh());
  } else {
    release();
    setActionError(await apiErrorMessage(res, "Couldn't leave this event."));
  }
}

  // Doesn't touch pickerError itself -- callers decide what to show
  // alongside the refreshed list (a load failure vs. a stale-row refresh
  // after a failed transfer shouldn't stomp on each other's messaging).
  async function fetchCandidates(): Promise<boolean> {
    begin("loadCandidates");
    const res = await fetch(`/api/events/${event.id}/reassign-candidates`);
    release();
    if (res.ok) {
      const body = await res.json();
      setCandidates(body.candidates ?? []);
      return true;
    }
    return false;
  }

  async function handleOpenPicker() {
    if (pickerOpen) {
      setPickerOpen(false);
      setCandidates(null);
      setPickerError(null);
      return;
    }
    setPickerOpen(true);
    setPickerError(null);
    const ok = await fetchCandidates();
    if (!ok) setPickerError("Couldn't load who's on this event.");
  }

  async function handleReassign(candidate: Candidate) {
    if (!candidate.userId) return;
    begin("reassign");
    setReassigningUserId(candidate.userId);
    setPickerError(null);
    const res = await fetch(`/api/events/${event.id}/reassign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ newOrganizerUserId: candidate.userId }),
    });
    if (res.ok) {
      // reassigningUserId is deliberately left set, as it always was: the
      // refresh rebuilds this chip from scratch, so the row keeps saying
      // "Transferring…" right up to the moment it's replaced.
      commit(() => router.refresh());
      return;
    }
    release();
    setPickerError(await apiErrorMessage(res, "Couldn't transfer the organizer role."));
    // Eligibility may have changed since the list was fetched (e.g. they
    // disconnected their write-target calendar in another tab) -- refresh
    // rather than leaving a stale eligible-looking row in place.
    await fetchCandidates();
    setReassigningUserId(null);
  }

  function handleEdit() {
    // Deliberately doesn't touch the original here -- it only gets
    // cancelled and then deleted once the replacement search is actually
    // submitted successfully (see components/NewEventForm.tsx), so there's
    // always exactly one live version of this search, never a gap where
    // neither exists.
    router.push(`/events/new?fromEvent=${event.id}`);
  }

  async function handleReschedule() {
    begin("reopen");
    setActionError(null);
    const res = await fetch(`/api/events/${event.id}/reopen`, { method: "POST" });
    if (res.ok) {
      commit(() => router.refresh());
    } else {
      release();
      setActionError(await apiErrorMessage(res, "Couldn't reschedule this event."));
    }
  }

  async function handleDelete() {
    if (!confirm("This will permanently delete this event from your Venndra profile, which cannot be undone. It will not affect your linked calendars. Are you sure you want to delete?")) return;
    begin("cancel"); // reusing the same key -- only one action button shows at a time in this case anyway
    setActionError(null);
    const res = await fetch(`/api/events/${event.id}`, { method: "DELETE" });
    if (res.ok) {
      commit(() => router.refresh());
    } else {
      release();
      setActionError(await apiErrorMessage(res, "Couldn't delete this event."));
    }
  }

  // timeFormat goes in the deps: it starts at the hydration-safe default and
  // lands a moment later (hooks/useTimeFormat), and this text has to be
  // recomputed when it does. useClientValue is still needed on top -- this
  // string IS on screen during the first pass, unlike EventResults' slot rows,
  // which do not exist until a fetch resolves.
  const headerText = useClientValue(
    () =>
      event.status === "CONFIRMED" && event.confirmedStart && event.confirmedEnd
        ? formatConfirmed(event.confirmedStart, event.confirmedEnd, timeFormat)
        : formatDateRange(event.searchStart, event.searchEnd),
    `${event.searchStart.slice(5, 7)}/${event.searchStart.slice(8, 10)} – ${event.searchEnd.slice(5, 7)}/${event.searchEnd.slice(8, 10)}`,
    [event.status, event.confirmedStart, event.confirmedEnd, event.searchStart, event.searchEnd, timeFormat]
  );

  const searchWindowText = useClientValue(
    () => formatDateRange(event.searchStart, event.searchEnd),
    `${event.searchStart.slice(5, 7)}/${event.searchStart.slice(8, 10)} – ${event.searchEnd.slice(5, 7)}/${event.searchEnd.slice(8, 10)}`
  );
  
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-white">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
      >
        <span className="min-w-0 flex-1 truncate font-medium">{event.title}</span>
        <span className="shrink-0 text-sm text-teal">{headerText}</span>
      </button>

      <div className="accordion" data-open={expanded}>
        <div className="accordion-inner">
          <div className="border-t border-line/60 px-4 py-3 text-sm">
            {/* The organizer gets their own action here rather than in the
                list below: they needn't be a participant row at all (the
                creator can take themselves off the invite list), and when
                they are, offering the same button twice would be noise. */}
            <div className="flex flex-wrap items-center gap-x-2 text-ink/70">
              <p>
                <span className="text-ink/50">Organizer: </span>
                {event.organizerName}
              </p>
              <FriendAction userId={event.creatorId} relation={event.organizerRelation} label={event.organizerName} />
            </div>
            {/* Names, not addresses. This list is shown to everyone on the
                event, so the old version handed each attendee the email of
                every other attendee -- most of whom they had never invited
                and might not know at all. Issue #6. Everyone here is a
                Venndra account (lib/friends.validateAllFriends refuses an
                invite otherwise), so there is always a display name or a
                deliberate choice to show an address in its place.

                One row per person since #32, so each can carry a friend
                action: meeting someone through an event is exactly when you'd
                want to add them, and making that a trip to /friends meant
                asking for an address the viewer was never given. */}
            <div className="mt-1.5 text-ink/70">
              <span className="text-ink/50">Invited:</span>
              <ul className="mt-1 grid grid-cols-1 gap-1 pl-3">
                {event.participants.map((p) => {
                  const label = displayName(p);
                  const isOrganizerRow = p.userId === event.creatorId;
                  return (
                    <li key={p.email} className="flex min-h-6 flex-wrap items-center gap-x-2">
                      <span className="min-w-0 truncate">
                        {label}
                        {p.relation === "self" && <span className="text-ink/40"> (you)</span>}
                        {isOrganizerRow && p.relation !== "self" && <span className="text-ink/40"> (organizer)</span>}
                      </span>
                      {!isOrganizerRow && <FriendAction userId={p.userId} relation={p.relation} label={label} />}
                    </li>
                  );
                })}
              </ul>
            </div>
            <p className="mt-1.5 text-ink/70">
              <span className="text-ink/50">Length: </span>
              {event.durationMin >= 60 ? `${event.durationMin / 60} hr` : `${event.durationMin} min`}
            </p>
            <p className="mt-1.5 text-ink/70">
              <span className="text-ink/50">Search window: </span>
              {searchWindowText}
            </p>
            <p className="mt-1.5 text-ink/70">
              <span className="text-ink/50">Times: </span>
              {formatFilters(event.filters)}
            </p>
            {event.minAttendees && (
              <p className="mt-1.5 text-ink/70">
                <span className="text-ink/50">Minimum: </span>
                {event.minAttendees}+ people free
              </p>
            )}
            {event.status === "CONFIRMED" && event.writeCalendarProvider === "APPLE_CALDAV" && (
              <p className="mt-2 rounded-lg bg-amber/10 px-3 py-2 text-xs text-ink/60">
                {event.isOrganizer
                  ? "You'll need to invite everyone to this manually — iCloud doesn't support automatic calendar invites through Venndra."
                  : `${event.organizerName} needs to invite everyone to this manually — iCloud doesn't support automatic calendar invites through Venndra.`}
              </p>
            )}
            {event.writeError && event.isOrganizer && (
              <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{event.writeError}</p>
            )}
            {event.isOrganizer && (event.status === "CANCELLED" || (event.status === "CONFIRMED" && event.isPast)) && (
              <button
                onClick={handleDelete}
                disabled={busy}
                className={buttonClass({ variant: "danger", className: "mt-3" })}
              >
                {pending === "cancel" ? "Deleting…" : "Delete"}
              </button>
            )}

            {event.status === "SEARCHING" && (
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href={`/events/${event.id}`} className={buttonClass({ variant: "primary", className: "inline-block" })}>
                  Pick a time
                </Link>
                {event.isOrganizer && (
                  <button
                    onClick={handleEdit}
                    disabled={busy}
                    className={buttonClass({ variant: "edit" })}
                  >
                    Edit this search
                  </button>
                )}
                {event.isOrganizer && hasOtherParticipants && (
                  <button
                    onClick={handleOpenPicker}
                    disabled={busy}
                    className={buttonClass({ variant: "edit" })}
                  >
                    {pending === "loadCandidates" ? "Loading…" : "Transfer organizer role"}
                  </button>
                )}
                {event.isOrganizer && (
                  <button
                    onClick={handleCancel}
                    disabled={busy}
                    className={buttonClass({ variant: "danger" })}
                  >
                    {pending === "cancel" ? "Cancelling…" : "Cancel this search"}
                  </button>
                )}
                {!event.isOrganizer && (
                  <button
                    onClick={handleLeave}
                    disabled={busy}
                    className={buttonClass({ variant: "danger" })}
                  >
                    {pending === "leave" ? "Leaving…" : "Leave this event"}
                  </button>
                )}
              </div>
            )}

            {event.isOrganizer && pickerOpen && event.status === "SEARCHING" && (
              <ReassignPicker
                candidates={candidates}
                confirmed={false}
                busy={busy}
                reassigningUserId={reassigningUserId}
                pickerError={pickerError}
                onPick={handleReassign}
                onClose={handleOpenPicker}
              />
            )}

            {event.isOrganizer && event.status === "CONFIRMED" && !event.isPast && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={handleReschedule}
                  disabled={busy}
                  className={buttonClass({ variant: "edit" })}
                >
                  {pending === "reopen" ? "Reopening…" : "Reschedule"}
                </button>
                {hasOtherParticipants && (
                  <button
                    onClick={handleOpenPicker}
                    disabled={busy}
                    className={buttonClass({ variant: "edit" })}
                  >
                    {pending === "loadCandidates" ? "Loading…" : "Transfer organizer role"}
                  </button>
                )}
                <button
                  onClick={handleCancel}
                  disabled={busy}
                  className={buttonClass({ variant: "danger" })}
                >
                  {pending === "cancel" ? "Cancelling…" : "Cancel event"}
                </button>
              </div>
            )}
            {event.isOrganizer && pickerOpen && event.status === "CONFIRMED" && !event.isPast && (
              <ReassignPicker
                candidates={candidates}
                confirmed={true}
                busy={busy}
                reassigningUserId={reassigningUserId}
                pickerError={pickerError}
                onPick={handleReassign}
                onClose={handleOpenPicker}
              />
            )}
            {!event.isOrganizer && event.status === "CONFIRMED" && !event.isPast && (
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={handleLeave}
                  disabled={busy}
                  className={buttonClass({ variant: "danger" })}
                >
                  {pending === "leave" ? "Leaving…" : "Leave this event"}
                </button>
              </div>
            )}
            {actionError && <p className="mt-2 text-sm text-red-600">{actionError}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** How long the "Sending friend request…" line stays up, Undo-able, before anything is sent. */
const UNDO_WINDOW_MS = 5000;
/** Then it fades over this long, and the request goes out once it's gone. Matches the duration-500 below. */
const FADE_MS = 500;

/**
 * The small orange + after a person's name (#32). Shown for anyone you aren't
 * friends with and haven't already asked; "requested" once you have; nothing
 * for friends or yourself, so a list of people you know stays a plain list.
 *
 * One button for both directions. If they've already asked you, the same + is
 * an accept: app/api/friends completes a request pending the other way rather
 * than creating a second one, so the chip needs no endpoint of its own and the
 * viewer needn't know which case they're in. Declining stays on /friends.
 *
 * A bare + doesn't say what it does, so the first press doesn't do it yet. It
 * puts up "Sending friend request…" with an Undo for UNDO_WINDOW_MS, fades,
 * and only then sends -- the person can see what they triggered and back out
 * before anyone is emailed. If the row unmounts inside that window (navigating
 * away), nothing is sent: an action they never saw finish shouldn't happen
 * behind their back.
 *
 * Sends by userId, never by name or address -- names collide since #6, and an
 * id can't be ambiguous about which of two "Sam"s it means. Success refreshes
 * the page rather than flipping local state, so the same person changes on
 * every chip at once (usePendingAction keeps it pending until that lands).
 */
function FriendAction({ userId, relation, label }: { userId: string | null; relation: Relation; label: string }) {
  const router = useRouter();
  const { busy, begin, release, commit } = usePendingAction<"send">();
  const [phase, setPhase] = useState<"idle" | "counting" | "fading">("idle");
  const [error, setError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => clearTimers, []);

  if (relation === "self" || relation === "friends" || userId === null) return null;
  if (relation === "sent") return <span className="text-xs text-ink/40">requested</span>;

  const accepting = relation === "received";

  function handlePlus() {
    setError(null);
    setSessionEnded(false);
    setPhase("counting");
    timers.current = [
      setTimeout(() => setPhase("fading"), UNDO_WINDOW_MS),
      setTimeout(send, UNDO_WINDOW_MS + FADE_MS),
    ];
  }

  function handleUndo() {
    clearTimers();
    setPhase("idle");
  }

  async function send() {
    timers.current = [];
    begin("send");
    const res = await fetch("/api/friends", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId }),
    });
    if (res.ok) {
      commit(() => router.refresh());
      return;
    }
    release();
    setPhase("idle");
    if (res.status === 401) {
      setSessionEnded(true);
      return;
    }
    setError(await apiErrorMessage(res, accepting ? "Couldn't accept that request." : "Couldn't send that request."));
    // 409 means this row is stale -- a request went out from another tab, or
    // you became friends in the meantime. Refresh so the row catches up: it
    // re-renders as "requested" or as nothing, which drops the message above
    // along with the +, and the new state is the answer anyway.
    if (res.status === 409) router.refresh();
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-x-2">
      {phase === "idle" && !busy ? (
        <button
          onClick={handlePlus}
          aria-label={accepting ? `Accept friend request from ${label}` : `Send friend request to ${label}`}
          title={accepting ? "Accept friend request" : "Send friend request"}
          // 1.08em (~15px at text-sm): chosen by eye, halfway between the
          // full 20px line height (too big) and Inter's 10px cap height
          // (too small). In em so it follows the row's font size.
          //
          // Vertical centre ~0.29em above the baseline, also chosen by eye:
          // halfway between centred on the capitals (0.35em -- Inter's caps
          // measure 0.70em as rendered) and equal overshoot of caps and y/j
          // descenders (0.2325em; descenders reach 0.235em below), after
          // trying both. Flex centring alone
          // puts it ~0.39em up; the 0.10em nudge brings it down. The ::after
          // widens the hit target to ~35px without enlarging the dot.
          className="relative flex h-[1.08em] w-[1.08em] shrink-0 translate-y-[0.1em] items-center justify-center rounded-full bg-amber text-white transition hover:brightness-105 active:brightness-95 after:absolute after:-inset-2.5 after:content-['']"
        >
          <svg viewBox="0 0 10 10" className="h-[65%] w-[65%]" aria-hidden="true">
            <path d="M5 1.5v7M1.5 5h7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
      ) : (
        // Stays mounted, transparent, while the request is in flight, so the
        // row doesn't jump twice (+ -> nothing -> "requested").
        <span
          role="status"
          className={`inline-flex items-center gap-2 text-xs text-ink/50 transition-opacity duration-500 ${
            phase === "counting" ? "opacity-100" : "opacity-0"
          }`}
        >
          {accepting ? "Accepting friend request…" : "Sending friend request…"}
          <button
            onClick={handleUndo}
            disabled={phase !== "counting"}
            className="font-medium text-teal underline-offset-2 hover:underline"
          >
            Undo
          </button>
        </span>
      )}
      {error && <span className="text-xs text-red-600">{error}</span>}
      {sessionEnded && (
        <SessionEndedNotice action={accepting ? "accept this request" : "send this request"} className="text-xs text-red-600" />
      )}
    </div>
  );
}

const INELIGIBLE_REASON_TEXT: Record<NonNullable<Candidate["reason"]>, string> = {
  "not-joined": "Hasn't joined Venndra yet.",
  "no-write-target": "No calendar set to receive new events.",
};

function ReassignPicker({
  candidates,
  confirmed,
  busy,
  reassigningUserId,
  pickerError,
  onPick,
  onClose,
}: {
  candidates: Candidate[] | null;
  confirmed: boolean;
  busy: boolean;
  reassigningUserId: string | null;
  pickerError: string | null;
  onPick: (candidate: Candidate) => void;
  onClose: () => void;
}) {
  return (
    <div className="mt-3 rounded-lg border border-line/60 p-3">
      {candidates === null ? (
        <p className="text-sm text-ink/50">Loading…</p>
      ) : candidates.length === 0 ? (
        <p className="text-sm text-ink/50">No one else is on this event.</p>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {candidates.map((c) => {
            const label = displayName(c);
            return (
              <div key={c.userId ?? c.email} className={`flex items-center justify-between gap-3 ${c.eligible ? "" : "opacity-50"}`}>
                <div>
                  <div className={`text-sm ${c.eligible ? "text-ink/80" : "text-ink/60"}`}>{label}</div>
                  {c.eligible ? (
                    <p className="mt-0.5 text-xs text-ink/50">
                      {label} will become the organizer. You&apos;ll stay on as a participant -- leave separately afterward if you&apos;d like to.
                      {c.provider === "APPLE_CALDAV"
                        ? confirmed
                          ? ` Since iCloud doesn't support automatic invites, ${label} will need to invite everyone manually.`
                          : ` Since iCloud doesn't support automatic invites, ${label} will need to invite everyone manually once a time is confirmed.`
                        : ""}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-xs text-ink/40">{INELIGIBLE_REASON_TEXT[c.reason ?? "not-joined"]}</p>
                  )}
                </div>
                {c.eligible && (
                  <button
                    onClick={() => onPick(c)}
                    disabled={busy}
                    // Only the row actually being handed off visually greys
                    // out -- the rest stay functionally disabled (the
                    // `disabled` attribute still blocks the click) but keep
                    // their normal appearance, rather than every row dimming
                    // for a single click elsewhere in the list.
                    className={`shrink-0 rounded-full bg-amber px-3 py-1.5 text-xs font-medium text-white ${
                      reassigningUserId === c.userId ? "opacity-50" : ""
                    }`}
                  >
                    {reassigningUserId === c.userId ? "Transferring…" : "Make organizer"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {pickerError && <p className="mt-2 text-sm text-red-600">{pickerError}</p>}
      <button
        onClick={onClose}
        disabled={busy}
        className="mt-3 text-xs font-medium text-ink/50 hover:text-ink/70 disabled:opacity-50"
      >
        Never mind
      </button>
    </div>
  );
}