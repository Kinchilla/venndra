"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useClientValue } from "../hooks/useClientValue";
import { useSaveState, type SaveState } from "../hooks/useSaveState";
import { useTimeFormat } from "../hooks/useTimeFormat";
import { useRefreshWhileVisible } from "../hooks/useRefreshWhileVisible";
import { formatDate, formatTime, type TimeFormat } from "../lib/timeFormat";
import { buttonClass } from "../lib/buttonStyles";
import { displayName } from "../lib/displayName";
import { apiErrorMessage, fetchJson } from "../lib/apiError";
import type { ParticipantAvailability } from "../lib/availabilitySlots";
import SaveIndicator from "./SaveIndicator";
import Caret from "./Caret";
import RankMenu from "./RankMenu";
import WindowResults from "./WindowResults";
import type { AvailabilityView } from "../lib/availabilityView";
import { ordinal } from "../lib/ordinal";

// ParticipantAvailability is imported, not redeclared (#30). The availability
// route hands `participants` through untouched -- no toISOString, no reshaping
// -- so the wire shape IS the server shape, and a second declaration could
// only ever drift from it. Type-only, so nothing from lib/ reaches this
// bundle.
//
// `email` is the join key -- votes come back keyed by address (TallyEntry
// below) and EventParticipant is uniquely keyed on [eventId, email]. It is
// matched on, never rendered: this table is visible to every attendee, so the
// label goes through lib/displayName. Issue #6.
type ParticipantStatus = ParticipantAvailability["status"];

/**
 * The wire form of lib/availabilitySlots' Slot, and deliberately NOT that
 * type -- the one duplicate here that is not duplication.
 *
 * The route JSON-encodes start and end with toISOString, so they arrive as
 * strings where the server holds Dates. One shared declaration would force one
 * of the two sides to lie about what it is holding, and a Date-typed value
 * that is really a string is the kind of thing that type-checks all the way to
 * a runtime crash. `participants` is the shared type precisely because that
 * field does cross unchanged.
 */
type Slot = {
  start: string;
  end: string;
  availableCount: number;
  totalConnected: number;
  participants: ParticipantAvailability[];
};
type SortMode = "headcount" | "time" | "votes";
type TallyEntry = { voteCount: number; score: number; voters: { email: string; rank: number }[] };
type VotingMode = "RANKED" | "UNRANKED";
/** myVotes is the signed-in person's ballot in rank order: index 0 is their 1st choice. */
type VoteState = { voteTopX: number; canVote: boolean; myVotes: string[] };

/**
 * The aggregate label, shared by the collapsed chip and the "most votes"
 * group headings. Ranked events show Borda points; unranked ones show a plain
 * count, because there a point IS a vote and calling it anything else would
 * imply a weighting that doesn't exist (#55).
 */
function scoreLabel(score: number, mode: VotingMode): string {
  if (mode === "UNRANKED") return `${score} ${score === 1 ? "vote" : "votes"}`;
  return `${score} ${score === 1 ? "pt" : "pts"}`;
}

// TimeFormat, formatTime, formatDate and the storage key moved to
// lib/timeFormat under #30. They were declared here, which is exactly why
// EventChip -- showing the same confirmed times over on /events -- ignored the
// preference and rendered whatever the browser's locale happened to default to.

export default function EventResults({
  eventId,
  isCreator,
  status: initialStatus,
  confirmedStart,
  confirmedEnd,
  votingEnabled,
  votingMode,
  writeCalendarProvider,
  organizerName,
  writeError,
  view,
  durationMin,
}: {
  eventId: string;
  isCreator: boolean;
  status: string;
  confirmedStart: string | null;
  confirmedEnd: string | null;
  votingEnabled: boolean;
  votingMode: VotingMode;
  writeCalendarProvider: string | null;
  organizerName: string;
  writeError: string | null;
  /**
   * Which results page to show while searching -- the app-wide switch in
   * lib/availabilityView. "windows" hands the searching state to
   * WindowResults; everything else here (confirmed, cancelled, cancelling the
   * search) is shared by both pages.
   */
  view: AvailabilityView;
  durationMin: number;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [sortMode, setSortMode] = useState<SortMode>("headcount");
  // Shared with EventChip via hooks/useTimeFormat. This component still owns
  // the toggle; it no longer owns the preference.
  const [timeFormat, changeTimeFormat] = useTimeFormat();
  const [data, setData] = useState<{ slots: Slot[]; minAttendees: number | null; totalParticipants: number } | null>(null);
  const [tally, setTally] = useState<Map<string, TallyEntry>>(new Map());
  const [voteState, setVoteState] = useState<VoteState | null>(null);
  // Keyed by slot, so "Saved" (or the error) shows in the row that was voted in.
  const voteSave = useSaveState();
  const [loading, setLoading] = useState(true);
  const [expandedStart, setExpandedStart] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Only start and end are ever read, so either page can set it: a slot, or
  // the range picked from a window in WindowResults.
  const [justConfirmed, setJustConfirmed] = useState<{ start: string; end: string } | null>(null);
  const [actionLoading, setActionLoading] = useState<"cancel" | "reopen" | null>(null);

  // Hooks must run unconditionally, so this is computed here even though
  // it's only ever actually shown in the CONFIRMED/justConfirmed branch's
  // JSX further down -- can't call useClientValue from inside that
  // conditional return. Both toLocaleDateString's weekday/month names and
  // toLocaleTimeString's own formatting are locale-dependent, and Node's
  // server-side default locale can genuinely disagree with the browser's
  // own -- computing either during SSR and hydrating against a different
  // browser-computed string crashes with a hydration mismatch. Fallback
  // mirrors EventChip's date-range fallback: a plain MM/DD sliced straight
  // from the ISO string for the date, blank for the times (EventChip's own
  // fallback doesn't attempt an approximate time either), so there's still
  // a recognizable placeholder rather than fully blank text pre-mount.
  const confirmedStartIso = justConfirmed?.start ?? confirmedStart;
  const confirmedEndIso = justConfirmed?.end ?? confirmedEnd;
  const confirmedDisplay = useClientValue(
    () => ({
      date: confirmedStartIso
        ? new Date(confirmedStartIso).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })
        : "",
      startTime: confirmedStartIso ? formatTime(confirmedStartIso, timeFormat) : "",
      endTime: confirmedEndIso ? formatTime(confirmedEndIso, timeFormat) : "",
    }),
    { date: confirmedStartIso ? `${confirmedStartIso.slice(5, 7)}/${confirmedStartIso.slice(8, 10)}` : "", startTime: "", endTime: "" },
    [confirmedStartIso, confirmedEndIso, timeFormat]
  );

  useEffect(() => {
    // WindowResults makes its own availability request. Doing this one too
    // would read everyone's calendars twice for a list nobody can see.
    if (status !== "SEARCHING" || view === "windows") return;
    setLoading(true);
    fetchJson<{ slots: Slot[]; minAttendees: number | null; totalParticipants: number }>(
      `/api/events/${eventId}/availability`
    )
      .then(setData)
      // The finally below already clears the spinner on failure; this is only
      // here so a dropped request isn't an unhandled rejection.
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [eventId, status, view]);

  // Bumped at the start of every ballot save. A vote fetch remembers the
  // value it started with, and its answer is thrown away if the value has
  // moved on: that answer describes the ballot from BEFORE the click, and
  // applying it would briefly undo the click on screen until the save's own
  // refresh corrected it. Mattered little while votes were only fetched at
  // load and after saves; matters now that a 30-second refresh can be in
  // flight at any moment.
  const ballotEdits = useRef(0);
  // Saves still waiting on the server. Background refreshes skip while any
  // are, for the same reason: until the PUT lands, the server's answer is
  // the old ballot.
  const savesInFlight = useRef(0);

  function refreshVotes() {
    const startedAt = ballotEdits.current;
    fetchJson<{
      tally?: { slotStart: string; voteCount: number; score: number; voters?: TallyEntry["voters"] }[];
      voteTopX?: number;
      canVote?: boolean;
      myVotes?: { slotStart: string; rank: number }[];
    }>(`/api/events/${eventId}/votes`)
      .then((d) => {
        if (ballotEdits.current !== startedAt) return; // superseded by a newer ballot
        const map = new Map<string, TallyEntry>();
        for (const t of d.tally ?? []) map.set(t.slotStart, { voteCount: t.voteCount, score: t.score, voters: t.voters ?? [] });
        setTally(map);
        setVoteState({
          voteTopX: d.voteTopX ?? 0,
          canVote: !!d.canVote,
          myVotes: (d.myVotes ?? [])
            .slice()
            .sort((a: any, b: any) => a.rank - b.rank)
            .map((v: any) => v.slotStart),
        });
      })
      // Leaves the last known tally on screen rather than blanking it.
      .catch(() => {});
  }

  useEffect(() => {
    if (status !== "SEARCHING" || !votingEnabled || view === "windows") return;
    refreshVotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, status, votingEnabled, view]);

  // Other people's votes. Without this the page only learned about them on
  // reload: two people voting side by side each saw only their own ballot.
  // Votes only -- availability reads everyone's calendars and must not run
  // on a timer. See hooks/useRefreshWhileVisible.
  useRefreshWhileVisible(
    () => {
      if (savesInFlight.current === 0) refreshVotes();
    },
    { intervalMs: 30_000, enabled: status === "SEARCHING" && votingEnabled && view !== "windows" }
  );

  // Every ballot change -- vote, un-vote, re-rank -- goes through here. The
  // PUT replaces the whole ballot and derives rank from array position
  // server-side, so the client only ever has to produce the new ordered list.
  // Saves immediately; there's no separate "review and save" step since
  // voting happens one slot at a time, spread across each slot's own row.
  // `rowKey` is the slot whose row shows the "Saved" acknowledgement.
  async function saveBallot(nextVotes: string[], rowKey: string, failMessage: string) {
    if (!voteState) return;
    const previous = voteState;
    const attempt = voteSave.start(rowKey);
    ballotEdits.current += 1;
    setVoteState({ ...voteState, myVotes: nextVotes }); // optimistic

    savesInFlight.current += 1;
    let res: Response;
    try {
      res = await fetch(`/api/events/${eventId}/votes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ picks: nextVotes }),
      });
    } finally {
      savesInFlight.current -= 1;
    }

    if (!res.ok) {
      setVoteState(previous); // revert
      attempt.fail(await apiErrorMessage(res, failMessage));
      return;
    }
    attempt.ok();
    refreshVotes(); // tally changed too, not just my own picks
  }

  // Adds this slot to the end of the ballot, or removes it.
  function handleToggleVote(slot: Slot) {
    if (!voteState) return;
    const alreadyVoted = voteState.myVotes.includes(slot.start);
    if (!alreadyVoted && voteState.myVotes.length >= voteState.voteTopX) return; // at the limit, ignore
    const nextVotes = alreadyVoted ? voteState.myVotes.filter((s) => s !== slot.start) : [...voteState.myVotes, slot.start];
    saveBallot(nextVotes, slot.start, "Couldn't save that vote.");
  }

  // Moves an already-voted slot to a new position (0-based), or removes it
  // when `toIndex` is null (#54). Everything between the old and new
  // positions shifts by one, which is exactly what the server will store --
  // the dropdown only ever offers ranks 1..N for N picks, so there are no
  // gaps to represent and what's shown is never a lie the next load corrects.
  function handleSetRank(slot: Slot, toIndex: number | null) {
    if (!voteState) return;
    const without = voteState.myVotes.filter((s) => s !== slot.start);
    if (toIndex === null) {
      saveBallot(without, slot.start, "Couldn't remove that vote.");
      return;
    }
    if (voteState.myVotes.indexOf(slot.start) === toIndex) return;
    const nextVotes = [...without.slice(0, toIndex), slot.start, ...without.slice(toIndex)];
    saveBallot(nextVotes, slot.start, "Couldn't change that ranking.");
  }

  // All three sort modes are computed client-side now, rather than
  // re-fetching from the server per mode -- "most votes" needs both the
  // availability data AND the vote tally together, and the client already
  // has both, so there's no reason to make the server redo this.
  //
  //
  // Each mode's primary order:
  //  - "time": pure chronological.
  //  - "headcount": most-free first, ties broken by time only. Votes
  //    deliberately do NOT affect ordering here -- casting a vote used to
  //    make a slot jump position within its tier, which was disorienting.
  //    Votes only ever reorder anything in "votes" mode itself.
  //  - "votes": highest weighted score first (a rank-1 pick is worth more
  //    than a rank-3 pick, not just "was it picked at all"), ties broken
  //    by headcount, then time.
  const groups = useMemo(() => {
    const scoreOf = (slot: Slot) => tally.get(slot.start)?.score ?? 0;

    const sorted = [...(data?.slots ?? [])].sort((a, b) => {
      if (sortMode === "time") {
        return new Date(a.start).getTime() - new Date(b.start).getTime();
      }
      if (sortMode === "votes") {
        return (
          scoreOf(b) - scoreOf(a) ||
          b.availableCount - a.availableCount ||
          new Date(a.start).getTime() - new Date(b.start).getTime()
        );
      }
      // headcount
      return b.availableCount - a.availableCount || new Date(a.start).getTime() - new Date(b.start).getTime();
    });

    const map = new Map<string, Slot[]>();
    for (const slot of sorted) {
      const key =
        sortMode === "time"
          ? formatDate(slot.start)
          : sortMode === "votes"
            ? scoreLabel(scoreOf(slot), votingMode)
            : `${slot.availableCount}/${data?.totalParticipants ?? 0} free`;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(slot);
    }
    return map;
  }, [data, sortMode, tally, votingMode]);

  function toggleExpanded(slotStart: string) {
    setError(null);
    setExpandedStart((prev) => (prev === slotStart ? null : slotStart));
  }

  async function handleConfirm(slot: { start: string; end: string }) {
    setConfirming(true);
    setError(null);
    const res = await fetch(`/api/events/${eventId}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start: slot.start }),
    });
    setConfirming(false);
    if (!res.ok) {
      setError(await apiErrorMessage(res, "Couldn't confirm that slot."));
      return;
    }
    setJustConfirmed(slot);
    setStatus("CONFIRMED");
  }

  async function handleCancel() {
    // Checks status directly rather than hedging with an "if it's already
    // confirmed" clause in the dialog text itself -- Venndra always knows
    // which state the event is in, so there's no reason to make the person
    // reading the dialog do that conditional reasoning themselves.
    let cancelConfirmText: string;
    if (status === "SEARCHING") {
      cancelConfirmText = "Cancel this search? This will delete it for everyone.";
    } else if (writeCalendarProvider === "APPLE_CALDAV") {
      // Apple write-back never sends real invites, so there's no
      // cancellation notice to send either -- it's only ever removed from
      // the organizer's own Apple calendar. Same reasoning as the "Locked
      // in" Apple note above.
      cancelConfirmText =
        "Cancel this event? It'll be removed from the organizer's Apple Calendar, but since iCloud doesn't support automatic invites, other attendees won't get a cancellation notice.";
    } else {
      cancelConfirmText = "Cancel this event? This will delete it for everyone -- everyone gets a cancellation notice on their calendar.";
    }
    if (!confirm(cancelConfirmText)) return;
    setActionLoading("cancel");
    const res = await fetch(`/api/events/${eventId}/cancel`, { method: "POST" });
    setActionLoading(null);
    if (res.ok) setStatus("CANCELLED");
  }

  async function handleReopen() {
    setActionLoading("reopen");
    const res = await fetch(`/api/events/${eventId}/reopen`, { method: "POST" });
    setActionLoading(null);
    if (res.ok) {
      setJustConfirmed(null);
      setExpandedStart(null);
      setStatus("SEARCHING");
      router.refresh();
    }
  }

  if (status === "CANCELLED") {
    return (
      <div className="rounded-2xl border border-line bg-white p-6">
        <p className="font-display text-xl font-semibold text-ink/60">This event was cancelled</p>
        <p className="mt-2 text-sm text-ink/50">
          {isCreator ? "You cancelled it" : "The organizer cancelled it"} — anyone who had it on their calendar was notified.
        </p>
      </div>
    );
  }

  if (status === "CONFIRMED" || justConfirmed) {
    return (
      <div className="rounded-2xl border border-teal bg-teal/5 p-6">
        <p className="font-display text-xl font-semibold text-teal">Locked in 🎉</p>
        <p className="mt-2 text-ink/70">
          {confirmedDisplay.date}, {confirmedDisplay.startTime}
          {" – "}
          {confirmedDisplay.endTime}
        </p>
        <p className="mt-1 text-sm text-ink/50">
          {writeCalendarProvider === "APPLE_CALDAV"
            ? `This was added to ${organizerName}'s Apple Calendar. Apple doesn't support automatic invites through Venndra yet — ${organizerName} will need to invite everyone manually.`
            : "A calendar invite is on its way to everyone."}
        </p>

        {writeError && isCreator && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{writeError}</p>}

        {isCreator && (
          <div className="mt-4 flex gap-3 border-t border-teal/20 pt-4">
            <button onClick={handleReopen} disabled={actionLoading !== null} className="text-sm text-teal hover:underline disabled:opacity-50">
              {actionLoading === "reopen" ? "Reopening…" : "Reschedule"}
            </button>
            <button onClick={handleCancel} disabled={actionLoading !== null} className="text-sm text-ink/40 hover:text-red-600 disabled:opacity-50">
              {actionLoading === "cancel" ? "Cancelling…" : "Cancel event"}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (view === "windows") {
    return (
      <div>
        <WindowResults
          eventId={eventId}
          isCreator={isCreator}
          votingEnabled={votingEnabled}
          votingMode={votingMode}
          durationMin={durationMin}
          timeFormat={timeFormat}
          changeTimeFormat={changeTimeFormat}
          confirming={confirming}
          confirmError={error}
          onConfirm={handleConfirm}
        />
        {isCreator && (
          <button onClick={handleCancel} disabled={actionLoading !== null} className="mt-6 text-sm text-ink/40 hover:text-red-600 disabled:opacity-50">
            {actionLoading === "cancel" ? "Cancelling…" : "Cancel this search"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink/50">
          {data?.minAttendees ? `Showing slots with ${data.minAttendees}+ free` : "Every open slot found"}
        </p>
        <div className="flex flex-wrap items-center gap-3 text-xs text-ink/50">
          <div className="flex rounded-full border border-line p-0.5">
            <button
              onClick={() => setSortMode("headcount")}
              className={`rounded-full px-2.5 py-1 ${sortMode === "headcount" ? "bg-teal text-white" : ""}`}
            >
              who's free
            </button>
            {votingEnabled && (
              <button
                onClick={() => setSortMode("votes")}
                className={`rounded-full px-2.5 py-1 ${sortMode === "votes" ? "bg-teal text-white" : ""}`}
              >
                most votes
              </button>
            )}
            <button
              onClick={() => setSortMode("time")}
              className={`rounded-full px-2.5 py-1 ${sortMode === "time" ? "bg-teal text-white" : ""}`}
            >
              earliest
            </button>
          </div>
          <div className="flex rounded-full border border-line p-0.5">
            <button
              onClick={() => changeTimeFormat("12h")}
              className={`rounded-full px-2.5 py-1 ${timeFormat === "12h" ? "bg-teal text-white" : ""}`}
            >
              12h
            </button>
            <button
              onClick={() => changeTimeFormat("24h")}
              className={`rounded-full px-2.5 py-1 ${timeFormat === "24h" ? "bg-teal text-white" : ""}`}
            >
              24h
            </button>
          </div>
        </div>
      </div>

      {loading && <p className="text-sm text-ink/50">Checking everyone's calendars…</p>}

      {!loading && groups.size === 0 && (
        <p className="text-sm text-ink/50">No slots match yet — try widening the search window or filters.</p>
      )}

      <div className="grid gap-6">
        {[...groups.entries()].map(([label, slots]) => (
          <SlotGroup
            key={label}
            groupLabel={label}
            slots={slots}
            totalParticipants={data?.totalParticipants ?? 0}
            timeFormat={timeFormat}
            showDateOnTile={sortMode !== "time"}
            tally={tally}
            votingEnabled={votingEnabled}
            votingMode={votingMode}
            voteState={voteState}
            voteSave={voteSave.state}
            onToggleVote={handleToggleVote}
            onSetRank={handleSetRank}
            expandedStart={expandedStart}
            onToggle={toggleExpanded}
            isCreator={isCreator}
            confirming={confirming}
            error={error}
            onConfirm={handleConfirm}
          />
        ))}
      </div>

      {isCreator && (
        <button onClick={handleCancel} disabled={actionLoading !== null} className="mt-6 text-sm text-ink/40 hover:text-red-600 disabled:opacity-50">
          {actionLoading === "cancel" ? "Cancelling…" : "Cancel this search"}
        </button>
      )}
    </div>
  );
}

const VISIBLE_SLOTS_PER_GROUP = 4;

/**
 * One group of slot rows -- a calendar day ("earliest" mode), a headcount
 * tier ("who's free" mode), or a vote-count tier ("most votes" mode) --
 * showing only the first few by default with a "show N more" toggle for
 * the rest.
 */
function SlotGroup({
  groupLabel,
  slots,
  totalParticipants,
  timeFormat,
  showDateOnTile,
  tally,
  votingEnabled,
  votingMode,
  voteState,
  voteSave,
  onToggleVote,
  onSetRank,
  expandedStart,
  onToggle,
  isCreator,
  confirming,
  error,
  onConfirm,
}: {
  groupLabel: string;
  slots: Slot[];
  totalParticipants: number;
  timeFormat: TimeFormat;
  showDateOnTile: boolean;
  tally: Map<string, TallyEntry>;
  votingEnabled: boolean;
  votingMode: VotingMode;
  voteState: VoteState | null;
  voteSave: SaveState;
  onToggleVote: (slot: Slot) => void;
  onSetRank: (slot: Slot, toIndex: number | null) => void;
  expandedStart: string | null;
  onToggle: (start: string) => void;
  isCreator: boolean;
  confirming: boolean;
  error: string | null;
  onConfirm: (slot: Slot) => void;
}) {
  const [expandedList, setExpandedList] = useState(false);
  const visible = expandedList ? slots : slots.slice(0, VISIBLE_SLOTS_PER_GROUP);
  const hiddenCount = slots.length - visible.length;

  return (
    <div>
      <p className="mb-2 font-mono-tight text-xs uppercase tracking-widest text-ink/50">{groupLabel}</p>
      <div className="grid gap-1.5">
        {visible.map((slot) => (
          <SlotRow
            key={slot.start}
            slot={slot}
            totalParticipants={totalParticipants}
            timeFormat={timeFormat}
            showDate={showDateOnTile}
            votes={tally.get(slot.start) ?? null}
            votingEnabled={votingEnabled}
            votingMode={votingMode}
            voteState={voteState}
            voteSave={voteSave}
            onToggleVote={() => onToggleVote(slot)}
            onSetRank={(toIndex) => onSetRank(slot, toIndex)}
            isOpen={expandedStart === slot.start}
            onToggle={() => onToggle(slot.start)}
            isCreator={isCreator}
            confirming={confirming}
            error={expandedStart === slot.start ? error : null}
            onConfirm={() => onConfirm(slot)}
          />
        ))}
      </div>
      {/*
        Both expand/collapse controls share one centred row. The wrapper is
        rendered only when one of them exists, so an empty flex container can't
        contribute its top margin and nudge the layout when neither applies.
      */}
      {(hiddenCount > 0 || (expandedList && slots.length > VISIBLE_SLOTS_PER_GROUP)) && (
        <div className="mt-1.5 flex justify-center">
          {hiddenCount > 0 && (
            <button
              onClick={() => setExpandedList(true)}
              className={buttonClass({ variant: "quiet", size: "nav", className: "inline-flex items-center gap-1.5" })}
            >
              +{hiddenCount} more
              <Caret />
            </button>
          )}
          {expandedList && slots.length > VISIBLE_SLOTS_PER_GROUP && (
            <button
              onClick={() => setExpandedList(false)}
              className={buttonClass({ variant: "quiet", size: "nav", className: "inline-flex items-center gap-1.5" })}
            >
              Show fewer
              <Caret up />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Red -> green gradient by fraction available, using muted tones that fit the rest of the palette. */
function gradientColors(ratio: number): { border: string; bg: string } {
  const clamped = Math.max(0, Math.min(1, ratio));
  const from = { r: 196, g: 87, b: 63 }; // muted brick red
  const to = { r: 63, g: 143, b: 92 }; // muted forest green
  const lerp = (a: number, b: number) => Math.round(a + (b - a) * clamped);
  const r = lerp(from.r, to.r);
  const g = lerp(from.g, to.g);
  const b = lerp(from.b, to.b);
  return { border: `rgb(${r} ${g} ${b})`, bg: `rgba(${r}, ${g}, ${b}, 0.12)` };
}

/** A single slot: a gradient-tinted row that expands in place to show every participant's status. */
function SlotRow({
  slot,
  totalParticipants,
  timeFormat,
  showDate,
  votes,
  votingEnabled,
  votingMode,
  voteState,
  voteSave,
  onToggleVote,
  onSetRank,
  isOpen,
  onToggle,
  isCreator,
  confirming,
  error,
  onConfirm,
}: {
  slot: Slot;
  totalParticipants: number;
  timeFormat: TimeFormat;
  showDate: boolean;
  votes: TallyEntry | null;
  votingEnabled: boolean;
  votingMode: VotingMode;
  voteState: VoteState | null;
  voteSave: SaveState;
  onToggleVote: () => void;
  onSetRank: (toIndex: number | null) => void;
  isOpen: boolean;
  onToggle: () => void;
  isCreator: boolean;
  confirming: boolean;
  error: string | null;
  onConfirm: () => void;
}) {
  const ratio = totalParticipants > 0 ? slot.availableCount / totalParticipants : 0;
  const { border, bg } = gradientColors(ratio);

  const myRankIndex = voteState?.myVotes.indexOf(slot.start) ?? -1;
  const isVoted = myRankIndex !== -1;
  const atVoteLimit = !!voteState && !isVoted && voteState.myVotes.length >= voteState.voteTopX;
  const ranked = votingMode === "RANKED";
  const myVoteLabel = ranked ? `Your ${ordinal(myRankIndex + 1)} choice` : "You voted for this";

  return (
    <div className="overflow-hidden rounded-xl border" style={{ borderColor: border }}>
      <button
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-sm transition-colors"
        style={{ backgroundColor: bg }}
      >
        <span className="min-w-0 flex items-center gap-2">
          <span className="font-medium">
            {showDate && <>{formatDate(slot.start)}, </>}
            {formatTime(slot.start, timeFormat)} – {formatTime(slot.end, timeFormat)}
          </span>
        </span>
        <span className="shrink-0 flex items-center gap-2">
          {/* Your own vote, visible without expanding (#56). A filled teal
              pill, deliberately unlike the plain amber aggregate beside it,
              so the two vote-ish numbers can't be read as the same kind of
              thing. Nothing at all when you haven't voted here -- most
              slots, for most people. */}
          {votingEnabled && isVoted && (
            <span className="rounded-full bg-teal px-1.5 py-0.5 text-[10px] font-bold text-white" title={myVoteLabel}>
              <span aria-hidden="true">{ranked ? `Your #${myRankIndex + 1}` : "✓ Voted"}</span>
              <span className="sr-only">{myVoteLabel}</span>
            </span>
          )}
          {votes && (
            <span
              className="text-xs font-medium text-amber"
              title={`${votes.voteCount} ${votes.voteCount === 1 ? "person" : "people"} voted for this`}
            >
              🗳️ {scoreLabel(votes.score, votingMode)}
            </span>
          )}
          <span className="text-xs font-medium" style={{ color: border }}>
            {slot.availableCount}/{totalParticipants} free
          </span>
          <Caret up={isOpen} className="text-ink/40" />
        </span>
      </button>

      <div className="accordion" data-open={isOpen}>
        <div className="accordion-inner">
          <div className="border-t border-line/60 bg-white p-3.5">
            <ul className="grid gap-1.5">
              {slot.participants.map((p) => {
                const theirVote = votes?.voters.find((v) => v.email === p.email);
                return (
                  <li key={p.email} className="flex items-center gap-2 text-sm">
                    <StatusIcon status={p.status} />
                    <span className={p.status === "unknown" ? "text-ink/40" : "text-ink/80"}>
                      {displayName(p)}
                    </span>
                    {theirVote && (
                      <span
                        className="rounded-full bg-amber/15 px-1.5 py-0.5 text-[10px] font-bold text-amber"
                        title={ranked ? `Ranked this their ${ordinal(theirVote.rank)} choice` : "Voted for this"}
                      >
                        {/* Unranked ballots still store an order, but it
                            carries no meaning, so it isn't shown. */}
                        🗳️{ranked && <> #{theirVote.rank}</>}
                      </span>
                    )}
                    {p.status === "unknown" && <span className="text-xs text-ink/30">(hasn't connected a calendar)</span>}
                    {p.status === "error" && <span className="text-xs text-orange-500/70">(couldn't check their calendar)</span>}
                  </li>
                );
              })}
            </ul>

            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

            <div className="mt-3.5 flex flex-wrap items-center gap-2">
              {/* Ranked + already voted: the button becomes a rank picker
                  (#54), so moving a 3rd choice to 1st is one change rather
                  than un-voting and re-voting everything in a new order.
                  A menu rather than drag-to-reorder: it works the same on
                  touch, and fits inside the accordion. See RankMenu for why
                  it isn't a native select. */}
              {votingEnabled && voteState?.canVote && ranked && isVoted && (
                <RankMenu currentIndex={myRankIndex} count={voteState.myVotes.length} onSelect={onSetRank} />
              )}
              {votingEnabled && voteState?.canVote && !(ranked && isVoted) && (
                <button
                  onClick={onToggleVote}
                  disabled={atVoteLimit}
                  title={atVoteLimit ? `You've used all ${voteState.voteTopX} of your votes` : undefined}
                  className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    isVoted ? "border-teal bg-teal text-white" : "border-line text-ink/70 hover:border-teal"
                  }`}
                >
                  {isVoted ? "✓ Voted" : "Vote"}
                </button>
              )}
              {isCreator ? (
                <button
                  onClick={onConfirm}
                  disabled={confirming}
                  className={buttonClass({ variant: "primary" })}
                >
                  {confirming ? "Locking in…" : "Choose this time"}
                </button>
              ) : (
                !votingEnabled && <p className="text-sm text-ink/50">Only the organizer can lock in a time.</p>
              )}
              {/* Last in the row so its appearing never nudges the buttons. */}
              {votingEnabled && <SaveIndicator state={voteSave} id={slot.start} />}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Small colored status badge, mirroring Google Calendar's own RSVP iconography. */
function StatusIcon({ status }: { status: ParticipantStatus }) {
  const common = "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-white";
  if (status === "free") {
    return (
      <span className={`${common} bg-[#3F8F5C]`} title="Free" aria-label="Free">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2 6.5L4.5 9L10 3" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (status === "busy") {
    return (
      <span className={`${common} bg-[#C4573F]`} title="Not free" aria-label="Not free">
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  if (status === "tentative") {
    return (
      <span className={`${common} bg-amber`} title="Tentative" aria-label="Tentative">
        <span className="text-[10px] font-bold leading-none">?</span>
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className={`${common} bg-orange-500`} title="Couldn't check their calendar right now" aria-label="Error">
        <span className="text-[10px] font-bold leading-none">!</span>
      </span>
    );
  }
  return (
    <span className={`${common} bg-ink/20`} title="Hasn't connected a calendar" aria-label="Unknown">
      <span className="text-[10px] font-bold leading-none">–</span>
    </span>
  );
}
