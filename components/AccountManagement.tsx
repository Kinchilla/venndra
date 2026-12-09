"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signOut } from "next-auth/react";
import { usePendingAction } from "../hooks/usePendingAction";
import { useSaveState } from "../hooks/useSaveState";
import Button from "./Button";
import SaveIndicator from "./SaveIndicator";

/**
 * The two ways out, as the last section of /settings.
 *
 * Renders the rows only -- the <section>, heading and blurb live in
 * app/settings/page.tsx alongside every other section's, which is what makes
 * this one look like Connected accounts rather than like a special case.
 *
 * Getting there took two passes worth recording, because both were the same
 * mistake in different clothes. It began as a red box headed "Danger zone",
 * then as a neutral white card still headed by its own <h2>. The colour was
 * wrong because it painted pausing as dangerous, when pausing is a setting
 * you might switch on for a fortnight and off again, no more alarming than a
 * timezone -- and it spent the page's only red on a container rather than on
 * the one control that had earned it. The card was wrong for a quieter
 * reason: nothing else on /settings is boxed, so a box didn't read as
 * "important", it read as "bolted on afterwards".
 *
 * What's left carries the weight where it belongs, in the buttons. Pausing
 * wears the `edit` variant, the same teal outline as every other reversible
 * change on the site, because that's exactly what it is: one click out, one
 * click back. Only deleting gets `danger`, and only deleting asks first. See
 * lib/pause.ts for how little pausing actually changes.
 */
export default function AccountManagement({
  initialPaused,
  upcomingOrganizedCount,
}: {
  initialPaused: boolean;
  /** Upcoming events this user organizes -- named in the delete dialog, since deleting cancels every one of them. */
  upcomingOrganizedCount: number;
}) {
  const router = useRouter();
  const [paused, setPaused] = useState(initialPaused);
  const { pending, busy, begin, release, commit, hold } = usePendingAction<"pause" | "delete">();
  // Which way the in-flight toggle is going. The button's working label used
  // to be derived from `paused`, which is fine only while that flips in the
  // same instant the label stops being shown -- it no longer does, since the
  // flip now waits for the refresh, so deriving from it flashed the opposite
  // word ("Unpausing…") for a frame on the way out. The label describes the
  // action, so it reads from the action.
  const [pausingTo, setPausingTo] = useState(false);
  // Delete's error only. Pause reports through pauseSave beside its own
  // button, like every other reversible setting on /settings (#52); delete
  // keeps the banner because there's no row left to put "Saved" in after it.
  const [error, setError] = useState<string | null>(null);
  const pauseSave = useSaveState();

  async function togglePause() {
    const next = !paused;
    setPausingTo(next);
    begin("pause");
    setError(null);
    const attempt = pauseSave.start();

    const res = await fetch("/api/me/pause", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paused: next }),
    });

    if (!res.ok) {
      release();
      attempt.fail(next ? "Couldn't pause your account. Try again." : "Couldn't unpause your account. Try again.");
      return;
    }

    // Nothing else on this page reads the pause state today, but /friends and
    // the event form do -- refreshing drops the Router Cache entries that
    // would otherwise show a stale answer on the way back. This is the one
    // action on the site that legitimately re-enables its own button, so it
    // waits for that refresh to commit before doing so rather than offering a
    // second pause while the first is still settling.
    //
    // setPaused goes INSIDE the transition, with the refresh, so the row's
    // heading and its description change at the same instant the button comes
    // back. Flipping it beforehand would rewrite the row to its new state
    // while the old one was still being saved.
    //
    // "Saved" rides in the same transition, so it appears with the new
    // heading rather than ahead of it.
    commit(() => {
      setPaused(next);
      attempt.ok();
      router.refresh();
    });
  }

  /**
   * Spells out the specific consequences for THIS account rather than
   * hedging, same as the disconnect dialog in ConnectedAccountsSection: the
   * count of events about to be cancelled is something Venndra already
   * knows, so the person reading shouldn't have to work it out or discover
   * it afterwards.
   */
  function deleteConfirmText() {
    const organizing =
      upcomingOrganizedCount > 0
        ? ` The ${upcomingOrganizedCount} upcoming event${
            upcomingOrganizedCount === 1 ? "" : "s"
          } you're organizing will be cancelled, and everyone invited will get a cancellation from their own calendar.`
        : "";

    return (
      "Delete your Venndra account? This cannot be undone.\n\n" +
      "You'll be removed from every event you've joined, from your friends' lists, and from any groups you're in." +
      organizing +
      "\n\nYour connected Google, Microsoft and iCloud accounts are released -- Venndra forgets them entirely, and you're free to start a new account with any of them later."
    );
  }

  async function handleDelete() {
    begin("delete");
    setError(null);

    const res = await fetch("/api/me", { method: "DELETE" });
    if (!res.ok) {
      release();
      setError("Couldn't delete your account. Try again, or get in touch if this keeps happening.");
      return;
    }

    // `hold` rather than `commit`: the account is gone and the sign-out
    // redirect is already on its way, so nothing re-enables this button --
    // re-enabling would only offer a second DELETE against a session that no
    // longer has a user behind it.
    hold();
    signOut({ callbackUrl: "/" });
  }

  return (
    <div className="mt-3">
      {error && (
        <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      )}

      {/*
        The same hairline-separated list Connected accounts above uses: two
        rows, each a description on the left and its button on the right,
        bounded top and bottom so the section has edges without needing a box.
        items-center rather than items-start because the buttons should line up
        with the row as a whole, not with the first line of a description that
        may wrap to three.

        The text column FLEXES rather than carrying a max width, and that's
        load-bearing. It was `max-w-md`, which pinned it at 448px of a 624px
        row and left the button whatever remained -- 160px. "Pause my account"
        fits that; "Unpause my account" is 176px, so merely pausing pushed the
        button onto its own line, left-aligned, every time. Giving the text
        `flex-1` inverts the priority: the button takes the width it needs and
        the description gets the rest, so no label can ever break the row.

        Stacked below `sm` because at phone widths a row would squeeze the
        description into a column barely wider than the button beside it.
      */}
      <ul className="divide-y divide-line/60 border-y border-line/60">
        <li className="flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          {/* Deliberately echoes the button beside it. Connected accounts
              names a subject on the left and an action on the right, and
              this row briefly did the same ("Your account is active") -- but
              that made the reader work out which sentence the button
              belonged to, where naming the action twice is instantly clear
              about what is on offer. Redundancy is the cheaper cost. */}
          <div className="min-w-0 sm:flex-1">
            <div className="text-sm text-ink/80">{paused ? "Your account is paused" : "Pause my account"}</div>
            <p className="mt-0.5 text-xs text-ink/40">
              {paused
                ? "Nobody can add you to new events while you're paused. Unpause whenever you like — nothing else about your account has changed."
                : "Nobody will be able to add you to new events. Events you're already on carry on as normal; if you want out of one of those, leave it yourself."}
            </p>
          </div>
          {/* Indicator on the button's left, so the button keeps its right
              edge aligned with Delete's below whatever the indicator says. */}
          <div className="flex shrink-0 items-center gap-3">
            <SaveIndicator state={pauseSave.state} />
            <Button variant="edit" onClick={togglePause} disabled={busy}>
              {pending === "pause"
                ? pausingTo
                  ? "Pausing…"
                  : "Unpausing…"
                : paused
                  ? "Unpause my account"
                  : "Pause my account"}
            </Button>
          </div>
        </li>

        <li className="flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <div className="min-w-0 sm:flex-1">
            <div className="text-sm text-ink/80">Delete my account</div>
            <p className="mt-0.5 text-xs text-ink/40">
              Removes you from Venndra for good — every event, friends list and group you&apos;re part of, and any
              connected calendar accounts. This can&apos;t be undone.
            </p>
          </div>
          <Button
            variant="danger"
            confirm={deleteConfirmText}
            onClick={handleDelete}
            disabled={busy}
            className="shrink-0"
          >
            {pending === "delete" ? "Deleting…" : "Delete my account"}
          </Button>
        </li>
      </ul>
    </div>
  );
}
