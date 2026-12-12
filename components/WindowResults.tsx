"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useSaveState } from "../hooks/useSaveState";
import { useRefreshWhileVisible } from "../hooks/useRefreshWhileVisible";
import { formatDate, formatTime, type TimeFormat } from "../lib/timeFormat";
import { displayName } from "../lib/displayName";
import { apiErrorMessage, fetchJson } from "../lib/apiError";
import { matchVotesToWindows, type VoteMatch, type WindowTally } from "../lib/voteMatching";
import { ordinal } from "../lib/ordinal";
import { buttonClass } from "../lib/buttonStyles";
import SaveIndicator from "./SaveIndicator";
import RankMenu from "./RankMenu";

/**
 * The availability-windows results page: one card per day, a strip per
 * search range showing how many people are free across it, and the windows
 * people vote on as pills along that strip. The replacement for the slot list
 * in EventResults, chosen by the app-wide switch in lib/availabilityView.
 * Design and decisions: lib/availabilityWindows (what a window is),
 * lib/voteMatching (where votes go).
 *
 * Rendered BY EventResults, which keeps the parts both pages share: the
 * confirmed and cancelled states, and cancelling the search. This component
 * owns only the searching state.
 *
 * Confirming: the organiser opens a window and picks a start inside it, in
 * 15-minute steps (LockInPicker). The request itself, and the confirmed
 * state afterwards, belong to EventResults -- the same code the slot page
 * confirms through.
 */

// Wire shapes: the routes JSON-encode every Date as an ISO string. Declared
// here rather than shared with lib/, for the reason EventResults gives for
// its Slot type -- a Date-typed field that really holds a string type-checks
// all the way to a runtime crash.
type Person = { email: string; name: string | null };
type Absentee = Person & {
  status: "busy" | "tentative" | "unknown" | "error";
  conflicts: { start: string; end: string; tentative: boolean }[];
};
type WireWindow = { day: string; start: string; end: string; free: Person[]; absent: Absentee[]; totalConnected: number };
type WireTimeline = { day: string; start: string; end: string; segments: { start: string; end: string; free: number }[] };
type WireVote = { email: string; start: string; end: string; rank: number; points: number };
type Range = { start: string; end: string };
type VotingMode = "RANKED" | "UNRANKED";
type SortMode = "most" | "votes" | "earliest";

const keyOf = (r: Range) => `${r.start}|${r.end}`;
const ms = (iso: string) => new Date(iso).getTime();
const asDates = (r: Range) => ({ start: new Date(r.start), end: new Date(r.end) });

/** People missing from a window who count against it. Unconnected people never could be in it, so they don't. */
const missingFrom = (w: WireWindow) => w.absent.filter((a) => a.status !== "unknown");

/** "Mon, Dec 14" from the creator's calendar date. UTC on both ends, so no timezone can move the day. */
function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}


function rangeLabel(r: Range, fmt: TimeFormat): string {
  return `${formatTime(r.start, fmt)} – ${formatTime(r.end, fmt)}`;
}

/**
 * The same range, short enough for a pill: "6–8 PM", "9:30 AM–2 PM", "18–20".
 * Drops ":00" minutes and, in 12-hour time, an AM/PM the two ends share.
 * Pills are as wide as their window, so a 2-hour window on a 12-hour strip
 * has about a sixth of the card -- too little for "6:00 PM – 8:00 PM". The
 * detail panel and the pill's hover text keep the full form.
 */
function compactRangeLabel(r: Range, fmt: TimeFormat): string {
  const trim = (t: string) => t.replace(/:00(?!\d)/, "");
  let a = trim(formatTime(r.start, fmt));
  const b = trim(formatTime(r.end, fmt));
  // \s covers the narrow no-break space Chrome puts before "PM".
  const suffix = /\s?[AP]\.?M\.?$/i;
  const sa = a.match(suffix)?.[0];
  const sb = b.match(suffix)?.[0];
  if (sa && sb && sa.trim().toUpperCase() === sb.trim().toUpperCase()) a = a.slice(0, -sa.length);
  return `${a}–${b}`;
}

function scoreLabel(score: number, mode: VotingMode): string {
  if (mode === "UNRANKED") return `${score} ${score === 1 ? "vote" : "votes"}`;
  return `${score} ${score === 1 ? "pt" : "pts"}`;
}

/** "without Eli", "without Eli and Ben", or "3 of 5" once naming people stops being readable. Plus "(maybe)" when every missing person is only tentative. */
function groupLabel(w: WireWindow): string {
  const missing = missingFrom(w);
  if (missing.length === 0) return "everyone";
  const names = missing.map((m) => displayName(m));
  const base =
    missing.length === 1
      ? `without ${names[0]}`
      : missing.length === 2
        ? `without ${names[0]} and ${names[1]}`
        : `${w.free.length} of ${w.free.length + missing.length}`;
  return missing.every((m) => m.status === "tentative") ? `${base} (maybe)` : base;
}

function rowLabel(missingCount: number): string {
  if (missingCount === 0) return "Everyone";
  return missingCount === 1 ? "Missing one person" : `Missing ${missingCount} people`;
}

/**
 * Strip shading for a stretch where `free` of `max` people are free: amber
 * when everyone is (the logo's overlap colour, and the same meaning), navy
 * fading with headcount otherwise, nothing when nobody is.
 */
function shade(free: number, max: number): string {
  if (max > 0 && free >= max) return "#E8963A";
  if (free <= 0) return "transparent";
  const alpha = max <= 1 ? 0.45 : Math.max(0.12, (0.45 * free) / (max - 1));
  return `rgba(38, 75, 93, ${alpha.toFixed(2)})`;
}

/**
 * Which headcount group a day falls under in "most people" order, by its best
 * window: everyone, then "4 of 5 free" and down, then days where nothing
 * fits. Shown as headings, like the slot page's "2/3 FREE", so the order
 * explains itself.
 */
function tierOf(d: { everyoneMs: number; bestFree: number; windowIdx: number[] }, maxFree = 0, minAttendees: number | null = null) {
  // `dot` matches the strip's shading for that headcount, so a heading's
  // colour and its cards' strips agree at a glance.
  if (d.everyoneMs > 0) return { rank: 0, label: "Everyone free", dot: "#E8963A" };
  if (d.windowIdx.length === 0) return { rank: Number.MAX_SAFE_INTEGER, label: noWindowLabel(minAttendees), dot: "#E4DDD0" };
  return { rank: 1_000 - d.bestFree, label: `${d.bestFree} of ${maxFree} free`, dot: "rgba(38, 75, 93, 0.45)" };
}

/**
 * A day with no windows. With a minimum headcount set, windows below it are
 * dropped, so "no windows" can mean "some people are free, just not enough"
 * -- and "No one free" would be wrong. The strip still shows how many were.
 */
function noWindowLabel(minAttendees: number | null): string {
  return minAttendees ? `Fewer than ${minAttendees} free` : "No one free";
}

export default function WindowResults({
  eventId,
  isCreator,
  votingEnabled,
  votingMode,
  durationMin,
  timeFormat,
  changeTimeFormat,
  confirming,
  confirmError,
  onConfirm,
}: {
  eventId: string;
  isCreator: boolean;
  votingEnabled: boolean;
  votingMode: VotingMode;
  /** For vote matching's "overlaps by at least the event's length". */
  durationMin: number;
  timeFormat: TimeFormat;
  changeTimeFormat: (f: TimeFormat) => void;
  /** EventResults' confirm request state, shared with the slot page. */
  confirming: boolean;
  confirmError: string | null;
  onConfirm: (range: Range) => void;
}) {
  const [data, setData] = useState<{
    windows: WireWindow[];
    timelines: WireTimeline[];
    minAttendees: number | null;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>("most");
  const [selected, setSelected] = useState<string | null>(null);
  /**
   * The "my votes" filter: null when off; when on, the days that had one of
   * my votes at the moment it was switched on. Remembered rather than worked
   * out live, so removing a vote while editing doesn't make that day -- and
   * the panel you're using -- vanish from under you. Days voted on since are
   * shown too. Switching it off and on again picks up the current set.
   */
  const [myDaysOnly, setMyDaysOnly] = useState<Set<string> | null>(null);

  const [votes, setVotes] = useState<WireVote[]>([]);
  /** The signed-in person's ballot as stored, best rank first. */
  const [myBallot, setMyBallot] = useState<Range[]>([]);
  const [voteTopX, setVoteTopX] = useState(0);
  const [canVote, setCanVote] = useState(false);
  const voteSave = useSaveState();

  useEffect(() => {
    fetchJson<{ windows: WireWindow[]; timelines: WireTimeline[]; minAttendees: number | null }>(
      `/api/events/${eventId}/availability`
    )
      .then((d) => setData({ windows: d.windows, timelines: d.timelines, minAttendees: d.minAttendees }))
      .catch(() => setLoadError("Couldn't check everyone's calendars. Try reloading."))
      .finally(() => setLoading(false));
  }, [eventId]);

  // Same guards as EventResults' slot voting, for the same reason: a vote
  // fetch that started before a ballot change describes the old ballot, and
  // applying it would briefly undo the click on screen.
  const ballotEdits = useRef(0);
  const savesInFlight = useRef(0);

  function refreshVotes() {
    const startedAt = ballotEdits.current;
    fetchJson<{
      voteTopX?: number | null;
      canVote?: boolean;
      votes?: WireVote[];
      myBallot?: (Range & { rank: number })[];
    }>(`/api/events/${eventId}/votes`)
      .then((d) => {
        if (ballotEdits.current !== startedAt) return;
        setVotes(d.votes ?? []);
        setMyBallot((d.myBallot ?? []).slice().sort((a, b) => a.rank - b.rank).map(({ start, end }) => ({ start, end })));
        setVoteTopX(d.voteTopX ?? 0);
        setCanVote(!!d.canVote);
      })
      .catch(() => {});
  }

  useEffect(() => {
    if (!votingEnabled) return;
    refreshVotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, votingEnabled]);

  // Other people's votes, without a reload. Votes only -- the availability
  // read hits everyone's calendars and must not run on a timer.
  useRefreshWhileVisible(
    () => {
      if (savesInFlight.current === 0) refreshVotes();
    },
    { intervalMs: 30_000, enabled: votingEnabled }
  );

  const windows = useMemo(() => data?.windows ?? [], [data]);
  const windowDates = useMemo(() => windows.map((w) => ({ ...asDates(w), free: w.free })), [windows]);

  // Where every vote lands now, and the tally per window.
  const tallies: WindowTally[] = useMemo(
    () =>
      matchVotesToWindows({
        windows: windowDates,
        durationMin,
        votes: votes.map((v) => ({ ...v, ...asDates(v) })),
      }).windows,
    [windowDates, durationMin, votes]
  );

  // Where MY ballot lands -- matched on its own, because the shared votes list
  // identifies voters by email and this page doesn't know which one is mine.
  const myMatches: VoteMatch[] = useMemo(
    () =>
      matchVotesToWindows({
        windows: windowDates,
        durationMin,
        votes: myBallot.map((r, i) => ({ email: "me", ...asDates(r), rank: i + 1, points: 0 })),
      }).votes,
    [windowDates, durationMin, myBallot]
  );

  /**
   * My ballot as it would be saved now, best rank first: each counted pick
   * refreshed to its window's current range, merged and unavailable picks
   * as cast, duplicates dropped. lib/voteMatching's refreshedBallot rule,
   * kept alongside which window each entry belongs to so a click can find
   * and remove it.
   */
  const entries = useMemo(() => {
    const seen = new Set<string>();
    const out: { range: Range; windowIndex: number | null; status: VoteMatch["status"] }[] = [];
    myBallot.forEach((r, i) => {
      const m = myMatches[i];
      if (!m) return;
      const range = m.status === "counted" ? { start: windows[m.windowIndex].start, end: windows[m.windowIndex].end } : r;
      const k = keyOf(range);
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ range, windowIndex: m.status === "unavailable" ? null : m.windowIndex, status: m.status });
    });
    return out;
  }, [myBallot, myMatches, windows]);

  /** windowIndex -> my 0-based rank for the pick that counts there. */
  const myRankByWindow = useMemo(() => {
    const map = new Map<number, number>();
    entries.forEach((e, i) => {
      if (e.status === "counted" && e.windowIndex !== null) map.set(e.windowIndex, i);
    });
    return map;
  }, [entries]);

  async function saveBallot(next: Range[], rowKey: string, failMessage: string) {
    const previous = myBallot;
    const attempt = voteSave.start(rowKey);
    ballotEdits.current += 1;
    setMyBallot(next); // optimistic

    savesInFlight.current += 1;
    let res: Response;
    try {
      res = await fetch(`/api/events/${eventId}/votes`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ picks: next }),
      });
    } finally {
      savesInFlight.current -= 1;
    }
    if (!res.ok) {
      setMyBallot(previous);
      attempt.fail(await apiErrorMessage(res, failMessage));
      return;
    }
    attempt.ok();
    refreshVotes();
  }

  function toggleVote(windowIndex: number) {
    const w = windows[windowIndex];
    const key = keyOf(w);
    const mine = entries.some((e) => e.windowIndex === windowIndex);
    if (mine) {
      saveBallot(
        entries.filter((e) => e.windowIndex !== windowIndex).map((e) => e.range),
        key,
        "Couldn't remove that vote."
      );
      return;
    }
    if (entries.length >= voteTopX) return; // at the limit; the button says so
    saveBallot([...entries.map((e) => e.range), { start: w.start, end: w.end }], key, "Couldn't save that vote.");
  }

  function setRank(windowIndex: number, toIndex: number | null) {
    const key = keyOf(windows[windowIndex]);
    const from = myRankByWindow.get(windowIndex);
    if (from === undefined) return;
    const without = entries.filter((_, i) => i !== from).map((e) => e.range);
    if (toIndex === null) {
      saveBallot(without, key, "Couldn't remove that vote.");
      return;
    }
    if (toIndex === from) return;
    saveBallot([...without.slice(0, toIndex), entries[from].range, ...without.slice(toIndex)], key, "Couldn't change that ranking.");
  }

  function removeEntry(index: number) {
    saveBallot(
      entries.filter((_, i) => i !== index).map((e) => e.range),
      "unavailable",
      "Couldn't remove that vote."
    );
  }

  // How many people a window could hold at most: everyone connected whose
  // calendar we can read. Unconnected people and unreadable calendars can
  // never be in a group, so the strip's "everyone" colour means "everyone we
  // can see", and the card says who isn't counted.
  const sample = windows[0];
  const notCounted = sample ? sample.absent.filter((a) => a.status === "unknown") : [];
  const unreadable = sample ? sample.absent.filter((a) => a.status === "error") : [];
  const maxFree = sample ? sample.free.length + missingFrom(sample).length - unreadable.length : 0;

  const days = useMemo(() => {
    const byDay = new Map<string, { day: string; ranges: WireTimeline[]; windowIdx: number[] }>();
    for (const t of data?.timelines ?? []) {
      if (t.segments.length === 0) continue; // fully in the past
      if (!byDay.has(t.day)) byDay.set(t.day, { day: t.day, ranges: [], windowIdx: [] });
      byDay.get(t.day)!.ranges.push(t);
    }
    windows.forEach((w, i) => byDay.get(w.day)?.windowIdx.push(i));

    const list = [...byDay.values()].map((d) => {
      const everyone = d.windowIdx.filter((i) => missingFrom(windows[i]).length === 0);
      return {
        ...d,
        everyoneMs: everyone.reduce((sum, i) => sum + ms(windows[i].end) - ms(windows[i].start), 0),
        bestFree: Math.max(0, ...d.windowIdx.map((i) => windows[i].free.length)),
        bestScore: Math.max(0, ...d.windowIdx.map((i) => tallies[i]?.score ?? 0)),
      };
    });

    return list.sort((a, b) => {
      // Pure chronology: every searched day, availability ignored.
      if (sortMode === "earliest") return a.day.localeCompare(b.day);
      if (sortMode === "votes") return b.bestScore - a.bestScore || a.day.localeCompare(b.day);
      // most people: by headcount tier (see tierOf), then by DATE within a
      // tier. Deliberately not by hours of overlap -- more time than the
      // event needs is a weak reason to rank one day above another, and the
      // card already shows it. Earliest-first within a tier is also how the
      // slot page breaks ties.
      return tierOf(a).rank - tierOf(b).rank || a.day.localeCompare(b.day);
    });
  }, [data, windows, tallies, sortMode]);

  // Only once the windows have arrived. Votes load much faster than the
  // availability check (which reads everyone's calendars), and until it
  // answers there are no windows -- so every pick would briefly look like it
  // no longer fits anywhere, then the notice would vanish.
  // Days holding a window that one of my votes counts toward.
  const votedDays = new Set([...myRankByWindow.keys()].flatMap((i) => (windows[i] ? [windows[i].day] : [])));
  const shownDays = myDaysOnly ? days.filter((d) => myDaysOnly.has(d.day) || votedDays.has(d.day)) : days;

  const unavailable = data
    ? entries.map((e, i) => ({ ...e, index: i })).filter((e) => e.status === "unavailable")
    : [];

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink/50">
          {data?.minAttendees ? `Showing windows with ${data.minAttendees}+ free` : "Every window that fits"}
        </p>
        <div className="flex flex-wrap items-center gap-3 text-xs text-ink/50">
          <div className="flex rounded-full border border-line p-0.5">
            <button
              onClick={() => setSortMode("most")}
              className={`rounded-full px-2.5 py-1 ${sortMode === "most" ? "bg-teal text-white" : ""}`}
            >
              most people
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
              onClick={() => setSortMode("earliest")}
              className={`rounded-full px-2.5 py-1 ${sortMode === "earliest" ? "bg-teal text-white" : ""}`}
            >
              earliest
            </button>
          </div>
          {/* How much of the ballot is used, so the limit isn't a surprise.
              Counts every pick, including ones that no longer fit anywhere:
              they still take up a vote until removed. */}
          {votingEnabled && canVote && voteTopX > 0 && (
            <span className={entries.length >= voteTopX ? "font-medium text-teal" : ""}>
              {entries.length} of {voteTopX} {voteTopX === 1 ? "vote" : "votes"} used
            </span>
          )}
          {votingEnabled && canVote && (
            <div className="flex rounded-full border border-line p-0.5">
              <button
                onClick={() => setMyDaysOnly((prev) => (prev ? null : new Set(votedDays)))}
                aria-pressed={myDaysOnly !== null}
                title="Only show days you've voted on"
                className={`rounded-full px-2.5 py-1 ${myDaysOnly ? "bg-teal text-white" : ""}`}
              >
                {myDaysOnly ? "✓ " : ""}my votes
              </button>
            </div>
          )}
          <div className="flex rounded-full border border-line p-0.5">
            {(["12h", "24h"] as const).map((f) => (
              <button
                key={f}
                onClick={() => changeTimeFormat(f)}
                className={`rounded-full px-2.5 py-1 ${timeFormat === f ? "bg-teal text-white" : ""}`}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && <p className="text-sm text-ink/50">Checking everyone&apos;s calendars…</p>}
      {loadError && <p className="text-sm text-red-600">{loadError}</p>}
      {!loading && !loadError && days.length === 0 && (
        <p className="text-sm text-ink/50">Nothing left to search — try widening the search window or filters.</p>
      )}
      {!loading && !loadError && days.length > 0 && shownDays.length === 0 && (
        <p className="text-sm text-ink/50">
          You haven&apos;t voted for any times yet.{" "}
          <button onClick={() => setMyDaysOnly(null)} className="text-teal hover:underline">
            Show all days
          </button>
        </p>
      )}

      {votingEnabled && unavailable.length > 0 && (
        <div className="mb-4 rounded-2xl border border-line bg-white p-4 text-sm">
          <p className="text-ink/70">
            {unavailable.length === 1 ? "One of your picks no longer fits" : "Some of your picks no longer fit"} anyone&apos;s
            calendar:
          </p>
          <ul className="mt-2 grid gap-1">
            {unavailable.map((e) => (
              <li key={keyOf(e.range)} className="flex items-center gap-3">
                <span className="text-ink/50">
                  #{e.index + 1} · {formatDate(e.range.start)}, {rangeLabel(e.range, timeFormat)}
                </span>
                <button onClick={() => removeEntry(e.index)} className="text-xs text-teal hover:underline">
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <SaveIndicator state={voteSave.state} id="unavailable" />
        </div>
      )}

      {(notCounted.length > 0 || unreadable.length > 0) && (
        <p className="mb-4 text-xs text-ink/50">
          {notCounted.length > 0 && (
            <>
              Not counted yet: {notCounted.map((p) => displayName(p)).join(", ")} (hasn&apos;t connected a calendar).{" "}
            </>
          )}
          {unreadable.length > 0 && (
            <>Couldn&apos;t check {unreadable.map((p) => displayName(p)).join(", ")}&apos;s calendar right now.</>
          )}
        </p>
      )}

      <div className="grid gap-3">
        {shownDays.map((d, di) => {
          const min = data?.minAttendees ?? null;
          const tier = tierOf(d, maxFree, min);
          const newTier = sortMode === "most" && (di === 0 || tierOf(shownDays[di - 1], maxFree, min).label !== tier.label);
          const tierSize = shownDays.filter((x) => tierOf(x, maxFree, min).label === tier.label).length;
          return (
          <div key={d.day} className={newTier && di > 0 ? "mt-6" : ""}>
          {/* A section heading, not a label: sans (the day titles are serif),
              full ink, with a dot in the strip's colour for this headcount
              and a rule across, so the groups are hard to miss. */}
          {newTier && (
            <h2 className="mb-3 flex items-center gap-2.5 font-sans text-base font-semibold text-ink">
              <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: tier.dot }} aria-hidden="true" />
              {tier.label}
              <span className="text-sm font-normal text-ink/50">
                · {tierSize} {tierSize === 1 ? "day" : "days"}
              </span>
              <span className="h-px flex-1 bg-line" aria-hidden="true" />
            </h2>
          )}
          <section className="rounded-2xl border border-line bg-[#FFFDF9] p-4 sm:p-5">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h3 className="font-display text-lg font-semibold">{dayLabel(d.day)}</h3>
              <span className={`text-xs ${d.everyoneMs > 0 ? "font-medium text-[#A8611A]" : "text-ink/50"}`}>
                {d.everyoneMs > 0
                  ? "Everyone free"
                  : d.windowIdx.length > 0
                    ? `${d.bestFree} of ${maxFree} free`
                    : noWindowLabel(data?.minAttendees ?? null)}
              </span>
            </div>

            <div className="grid gap-5">
              {d.ranges.map((range) => (
                <RangeStrip
                  key={range.start}
                  range={range}
                  windows={windows}
                  windowIdx={d.windowIdx.filter((i) => ms(windows[i].start) >= ms(range.start) && ms(windows[i].end) <= ms(range.end))}
                  maxFree={maxFree}
                  timeFormat={timeFormat}
                  tallies={tallies}
                  votingMode={votingMode}
                  votingEnabled={votingEnabled}
                  myRankByWindow={myRankByWindow}
                  selected={selected}
                  onSelect={(k) => setSelected((prev) => (prev === k ? null : k))}
                  renderPanel={(i) => (
                    <WindowPanel
                      key={keyOf(windows[i])}
                      w={windows[i]}
                      durationMin={durationMin}
                      confirming={confirming}
                      confirmError={confirmError}
                      onConfirm={onConfirm}
                      tally={tallies[i]}
                      timeFormat={timeFormat}
                      votingEnabled={votingEnabled}
                      votingMode={votingMode}
                      canVote={canVote}
                      myRank={myRankByWindow.get(i)}
                      mergedRanks={entries.flatMap((e, idx) => (e.status === "merged" && e.windowIndex === i ? [idx + 1] : []))}
                      ballotSize={entries.length}
                      voteTopX={voteTopX}
                      isCreator={isCreator}
                      saveState={voteSave.state}
                      onToggleVote={() => toggleVote(i)}
                      onSetRank={(to) => setRank(i, to)}
                    />
                  )}
                />
              ))}
            </div>
          </section>
          </div>
          );
        })}
      </div>
    </div>
  );
}

function RangeStrip({
  range,
  windows,
  windowIdx,
  maxFree,
  timeFormat,
  tallies,
  votingMode,
  votingEnabled,
  myRankByWindow,
  selected,
  onSelect,
  renderPanel,
}: {
  range: WireTimeline;
  windows: WireWindow[];
  windowIdx: number[];
  maxFree: number;
  timeFormat: TimeFormat;
  tallies: WindowTally[];
  votingMode: VotingMode;
  votingEnabled: boolean;
  myRankByWindow: Map<number, number>;
  selected: string | null;
  onSelect: (key: string) => void;
  renderPanel: (windowIndex: number) => React.ReactNode;
}) {
  const r0 = ms(range.start);
  const span = ms(range.end) - r0;
  const pct = (iso: string) => `${(((ms(iso) - r0) / span) * 100).toFixed(3)}%`;
  const width = (a: string, b: string) => `${(((ms(b) - ms(a)) / span) * 100).toFixed(3)}%`;

  // Axis labels at the range's ends and wherever the shading changes, skipping
  // any too close to the previous one to read.
  const ticks: string[] = [];
  for (const iso of [range.start, ...range.segments.map((s) => s.start), range.end]) {
    const last = ticks[ticks.length - 1];
    if (last === undefined || (ms(iso) - ms(last)) / span >= 0.12) ticks.push(iso);
  }
  if (ticks[ticks.length - 1] !== range.end) ticks[ticks.length - 1] = range.end;

  // One row per group (identical set of missing people), fewest missing first.
  // A group's windows never overlap, so they share a row.
  const rows = new Map<string, number[]>();
  for (const i of windowIdx) {
    const k = missingFrom(windows[i]).map((m) => m.email).sort().join(",");
    if (!rows.has(k)) rows.set(k, []);
    rows.get(k)!.push(i);
  }
  const orderedRows = [...rows.values()].sort(
    (a, b) => missingFrom(windows[a[0]]).length - missingFrom(windows[b[0]]).length
  );
  const selectedIdx = windowIdx.find((i) => keyOf(windows[i]) === selected);

  // The panel stays mounted showing the last window opened here, so closing
  // animates shut instead of vanishing. Adjusted during render (React's
  // "storing information from previous renders" pattern) rather than in an
  // effect, so the panel never renders a frame with stale content.
  const [shownIdx, setShownIdx] = useState(selectedIdx);
  if (selectedIdx !== undefined && selectedIdx !== shownIdx) setShownIdx(selectedIdx);
  const panelOpen = selectedIdx !== undefined;

  return (
    <div>
      <div className="relative h-2.5 overflow-hidden rounded-full bg-line">
        {range.segments.map((s) => (
          <div
            key={s.start}
            className="absolute inset-y-0"
            style={{ left: pct(s.start), width: width(s.start, s.end), background: shade(s.free, maxFree) }}
            title={`${rangeLabel(s, timeFormat)}: ${s.free} of ${maxFree} free`}
          />
        ))}
      </div>
      <div className="relative mt-1 h-4 text-[11px] text-ink/50">
        {ticks.map((iso, i) => (
          <span
            key={iso}
            className="absolute whitespace-nowrap"
            style={{
              left: pct(iso),
              transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {formatTime(iso, timeFormat)}
          </span>
        ))}
      </div>

      {windowIdx.length === 0 && <p className="mt-2 text-xs text-ink/50">No window here fits the event.</p>}

      {orderedRows.map((row, ri) => {
        const missing = missingFrom(windows[row[0]]).length;
        const prevMissing = ri > 0 ? missingFrom(windows[orderedRows[ri - 1][0]]).length : -1;
        return (
          <div key={row.join(",")}>
            {missing !== prevMissing && (
              <p className="mb-1 mt-3 font-mono-tight text-[11px] uppercase tracking-widest text-ink/50">{rowLabel(missing)}</p>
            )}
            <div className="relative h-7">
              {row.map((i) => {
                const w = windows[i];
                const everyone = missing === 0;
                const voted = myRankByWindow.has(i);
                const score = tallies[i]?.score ?? 0;
                const label = everyone ? rangeLabel(w, timeFormat) : `${rangeLabel(w, timeFormat)} · ${groupLabel(w)}`;
                const shortLabel = everyone
                  ? compactRangeLabel(w, timeFormat)
                  : `${compactRangeLabel(w, timeFormat)} · ${groupLabel(w)}`;
                return (
                  <button
                    key={keyOf(w)}
                    type="button"
                    onClick={() => onSelect(keyOf(w))}
                    aria-expanded={selected === keyOf(w)}
                    title={label}
                    // The navy ring marks the window whose details are open; a
                    // vote is shown by the tick alone. Drawn as border + 1px
                    // shadow so it sits right on the pill's edge, no gap.
                    className={`absolute inset-y-0 flex items-center gap-1 overflow-hidden whitespace-nowrap rounded-full border pl-1.5 pr-2.5 text-xs font-medium transition-shadow ${
                      everyone ? "border-transparent bg-overlap text-ink" : "border-dashed border-teal/40 bg-teal/[0.07] text-teal"
                    } ${selected === keyOf(w) ? "border-solid !border-teal shadow-[0_0_0_1px_#264B5D]" : ""}`}
                    style={{ left: pct(w.start), width: width(w.start, w.end) }}
                  >
                    {/* The tick's space is always reserved, so voting never shifts the text. */}
                    <span className={`w-3.5 shrink-0 text-center ${voted ? "visible" : "invisible"}`} aria-hidden="true">
                      ✓
                    </span>
                    {/* The time keeps its width and the score gives way first: on a
                        narrow pill "6–8 PM" matters more than "3 pts", which the
                        detail panel repeats anyway. */}
                    <span className={everyone ? "shrink-0" : "truncate"}>{shortLabel}</span>
                    {/* Left off pills under a fifth of the strip: there it could
                        only show as a sliver beside the time. The open panel
                        always shows it. */}
                    {votingEnabled && score > 0 && (ms(w.end) - ms(w.start)) / span >= 0.2 && (
                      <span className="ml-auto min-w-0 truncate pl-1 text-[10px] opacity-75">
                        {scoreLabel(score, votingMode)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}

      {/* Smooth open and close, like every expanding section in the app
          (the .accordion classes in app/globals.css). */}
      <div className="accordion" data-open={panelOpen}>
        <div className="accordion-inner">{shownIdx !== undefined && windowIdx.includes(shownIdx) && renderPanel(shownIdx)}</div>
      </div>
    </div>
  );
}

function WindowPanel({
  w,
  durationMin,
  confirming,
  confirmError,
  onConfirm,
  tally,
  timeFormat,
  votingEnabled,
  votingMode,
  canVote,
  myRank,
  mergedRanks,
  ballotSize,
  voteTopX,
  isCreator,
  saveState,
  onToggleVote,
  onSetRank,
}: {
  w: WireWindow;
  durationMin: number;
  confirming: boolean;
  confirmError: string | null;
  onConfirm: (range: Range) => void;
  tally: WindowTally | undefined;
  timeFormat: TimeFormat;
  votingEnabled: boolean;
  votingMode: VotingMode;
  canVote: boolean;
  myRank: number | undefined;
  mergedRanks: number[];
  ballotSize: number;
  voteTopX: number;
  isCreator: boolean;
  saveState: ReturnType<typeof useSaveState>["state"];
  onToggleVote: () => void;
  onSetRank: (toIndex: number | null) => void;
}) {
  const ranked = votingMode === "RANKED";
  const voted = myRank !== undefined;
  const atLimit = !voted && ballotSize >= voteTopX;
  const voteOf = (email: string) => tally?.voters.find((v) => v.email === email);

  const people: { p: Person; status: "free" | Absentee["status"]; conflicts: Absentee["conflicts"] }[] = [
    ...w.free.map((p) => ({ p, status: "free" as const, conflicts: [] })),
    ...missingFrom(w).map((a) => ({ p: a, status: a.status, conflicts: a.conflicts })),
  ];

  return (
    // pt-3 on a wrapper rather than mt-3 on the box: a margin inside the
    // accordion would stay visible as a gap while it's closed.
    <div className="pt-3">
    <div className="rounded-xl border border-line bg-white p-3.5">
      <p className="text-sm font-medium text-ink/80">
        {rangeLabel(w, timeFormat)} · {groupLabel(w)}
        {votingEnabled && tally && tally.score > 0 && (
          <span className="ml-2 font-normal text-ink/50">{scoreLabel(tally.score, votingMode)}</span>
        )}
      </p>
      {!isCreator && (
        <p className="mt-0.5 text-xs text-ink/50">The organizer picks the exact start inside this window when they lock it in.</p>
      )}

      <ul className="mt-3 grid gap-1.5">
        {people.map(({ p, status, conflicts }) => {
          const theirVote = voteOf(p.email);
          return (
            <li key={p.email} className="flex flex-wrap items-center gap-2 text-sm">
              <PersonIcon status={status} />
              <span className="text-ink/80">{displayName(p)}</span>
              {theirVote && (
                <span
                  className="rounded-full bg-teal/10 px-1.5 py-0.5 text-[10px] font-bold text-teal"
                  title={ranked ? `Ranked this their ${ordinal(theirVote.rank)} choice` : "Voted for this"}
                >
                  🗳️{ranked && <> #{theirVote.rank}</>}
                </span>
              )}
              {conflicts.map((c) => (
                <span
                  key={c.start}
                  className={c.tentative ? "rounded-full bg-teal/[0.08] px-2 py-0.5 text-[11px] font-medium text-teal" : "text-xs text-ink/50"}
                >
                  {c.tentative ? "maybe busy" : "busy"} {rangeLabel(c, timeFormat)}
                </span>
              ))}
              {status === "error" && <span className="text-xs text-orange-500/70">(couldn&apos;t check their calendar)</span>}
            </li>
          );
        })}
      </ul>

      {mergedRanks.length > 0 && (
        <p className="mt-3 text-xs text-ink/50">
          Your {mergedRanks.map((r) => `#${r}`).join(" and ")} {mergedRanks.length === 1 ? "pick also lands" : "picks also land"} here, so
          only {voted ? `your #${myRank! + 1}` : "your best-ranked one"} counts.
        </p>
      )}

      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {votingEnabled && canVote && ranked && voted && <RankMenu currentIndex={myRank!} count={ballotSize} onSelect={onSetRank} />}
        {votingEnabled && canVote && !(ranked && voted) && (
          <button
            onClick={onToggleVote}
            // Greyed out at the vote limit, with the explanation beside it --
            // as on the slot page. A vote already cast stays clickable, since
            // removing it is how you free one up.
            disabled={atLimit}
            className={`rounded-full border px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              voted ? "border-teal bg-teal text-white" : "border-line text-ink/70 enabled:hover:border-teal"
            }`}
          >
            {voted ? "✓ Voted" : "Vote"}
          </button>
        )}
        {votingEnabled && canVote && atLimit && (
          <span className="text-xs text-ink/50">You&apos;ve used all {voteTopX} of your votes — remove one to pick this.</span>
        )}
        {!votingEnabled && !isCreator && <p className="text-sm text-ink/50">Only the organizer can lock in a time.</p>}
        {votingEnabled && <SaveIndicator state={saveState} id={keyOf(w)} />}
      </div>

      {isCreator && (
        <LockInPicker
          w={w}
          durationMin={durationMin}
          timeFormat={timeFormat}
          confirming={confirming}
          error={confirmError}
          onConfirm={onConfirm}
        />
      )}
    </div>
    </div>
  );
}

const STEP_MS = 15 * 60_000;

/**
 * The organiser's half of a window: pick the exact start, then lock it in.
 *
 * Starts are offered every 15 minutes from the window's start to the last
 * one that still fits the event -- the same quarter-hour grid the windows
 * are built on, so every option is one where the window's whole group can
 * come. Defaults to the earliest. A window exactly one event long has one
 * start, so it shows that instead of a one-item menu.
 *
 * A native <select>: a plain list of times is what it's good at, and it
 * gets the platform's own picker on phones. (RankMenu is custom for reasons
 * specific to reordering a ballot that don't apply here.)
 *
 * The panel is keyed by window, so opening another window starts the choice
 * afresh rather than carrying over a start that may not fit it.
 */
function LockInPicker({
  w,
  durationMin,
  timeFormat,
  confirming,
  error,
  onConfirm,
}: {
  w: WireWindow;
  durationMin: number;
  timeFormat: TimeFormat;
  confirming: boolean;
  error: string | null;
  onConfirm: (range: Range) => void;
}) {
  const durationMs = durationMin * 60_000;
  const starts: string[] = [];
  for (let t = ms(w.start); t + durationMs <= ms(w.end); t += STEP_MS) starts.push(new Date(t).toISOString());
  const [start, setStart] = useState(starts[0]);
  if (!start) return null; // a window shorter than the event can't exist, but nothing to offer if it did
  const end = new Date(ms(start) + durationMs).toISOString();

  return (
    <div className="mt-4 border-t border-line pt-3.5">
      <p className="text-sm font-medium text-ink/80">Lock in a time</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        {starts.length > 1 ? (
          <label className="flex items-center gap-2 text-ink/70">
            Start at
            <select
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className="rounded-full border border-line bg-white px-3 py-1.5 text-sm text-ink focus:border-teal"
            >
              {starts.map((s) => (
                <option key={s} value={s}>
                  {formatTime(s, timeFormat)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-ink/70">Starts at {formatTime(start, timeFormat)}</span>
        )}
        <span className="text-ink/50">
          → {rangeLabel({ start, end }, timeFormat)}
        </span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button onClick={() => onConfirm({ start, end })} disabled={confirming} className={buttonClass({ variant: "primary" })}>
          {confirming ? "Locking in…" : `Lock in ${formatTime(start, timeFormat)}`}
        </button>
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </div>
  );
}

/**
 * Free and busy match the slot page's icons. Tentative is a navy-teal
 * outlined "?" rather than the slot page's solid amber: on this page amber
 * means "everyone can make it", and an amber "?" beside an amber pill reads
 * as good news.
 */
function PersonIcon({ status }: { status: "free" | Absentee["status"] }) {
  const common = "flex h-5 w-5 shrink-0 items-center justify-center rounded-full";
  if (status === "free") {
    return (
      <span className={`${common} bg-[#3F8F5C] text-white`} title="Free" aria-label="Free">
        <svg width="11" height="11" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2 6.5L4.5 9L10 3" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
    );
  }
  if (status === "busy") {
    return (
      <span className={`${common} bg-[#C4573F] text-white`} title="Not free" aria-label="Not free">
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="white" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      </span>
    );
  }
  if (status === "tentative") {
    return (
      <span className={`${common} border-[1.5px] border-teal bg-white text-teal`} title="Tentative" aria-label="Tentative">
        <span className="text-[10px] font-bold leading-none">?</span>
      </span>
    );
  }
  return (
    <span className={`${common} bg-orange-500 text-white`} title="Couldn't check their calendar right now" aria-label="Error">
      <span className="text-[10px] font-bold leading-none">!</span>
    </span>
  );
}
