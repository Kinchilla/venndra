"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// A row that has been told to leave fades, then collapses (see the .chip-row
// rules in globals.css). Its end is driven by the row's transitionend rather
// than a timer, so that `prefers-reduced-motion` -- which collapses every
// duration to ~0 -- removes it immediately instead of leaving it sitting there
// for the length of an animation that never ran. These are only backstops for
// an end event that never arrives, e.g. the tab backgrounded partway through,
// so they sit comfortably above the durations in the stylesheet (300ms +
// 240ms to leave, 320ms to enter) rather than racing them.
const LEAVE_FALLBACK_MS = 900;
const ENTER_FALLBACK_MS = 600;

const ChipLeavingContext = createContext(false);

/**
 * True inside a row that is on its way out. A chip's own action state reads
 * this so that "Removing…" holds for the length of the fade instead of
 * flipping back to "Remove friend" the moment the refresh commits -- see
 * hooks/usePendingAction.
 */
export function useChipLeaving(): boolean {
  return useContext(ChipLeavingContext);
}

/**
 * The one place a chip's enter/leave animation lives. Whoever owns the list
 * decides *when* a row leaves or enters (SearchableSection for the
 * server-rendered lists, SuggestedFriendsSection for its own client state);
 * this decides how, and reports back when it's done.
 *
 * `appear` is for things that should grow in whenever they mount, decided once
 * at mount -- an empty-state line, a section reappearing. `entering` is for a
 * parent that tracks entry itself.
 */
export default function ChipRow({
  id = "",
  leaving = false,
  entering = false,
  appear = false,
  onLeft,
  onEntered,
  children,
}: {
  id?: string;
  leaving?: boolean;
  entering?: boolean;
  appear?: boolean;
  onLeft?: (id: string) => void;
  onEntered?: (id: string) => void;
  children: ReactNode;
}) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [appearing, setAppearing] = useState(appear);
  const isEntering = entering || appearing;
  const parentLeaving = useChipLeaving();

  useEffect(() => {
    if (!leaving || !el || !onLeft) return;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      onLeft(id);
    };
    // Only the collapse ends the row -- the opacity transition finishes first,
    // while the chip still occupies its space. The target check matters when
    // rows are nested (a section collapsing around its own rows): their
    // transitionend events bubble up through this element too.
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target === el && e.propertyName === "grid-template-rows") finish();
    };
    el.addEventListener("transitionend", onTransitionEnd);
    const timer = window.setTimeout(finish, LEAVE_FALLBACK_MS);
    return () => {
      el.removeEventListener("transitionend", onTransitionEnd);
      window.clearTimeout(timer);
    };
  }, [leaving, el, id, onLeft]);

  useEffect(() => {
    if (!isEntering || !el) return;
    // Cleared once it has played: the fade-in keyframe holds opacity via
    // fill-mode, and an animation's filled value outranks a transition, so
    // leaving it applied would stop this row from ever fading back out.
    const finish = () => {
      setAppearing(false);
      onEntered?.(id);
    };
    const onAnimationEnd = (e: AnimationEvent) => {
      if (e.target === el) finish();
    };
    el.addEventListener("animationend", onAnimationEnd);
    const timer = window.setTimeout(finish, ENTER_FALLBACK_MS);
    return () => {
      el.removeEventListener("animationend", onAnimationEnd);
      window.clearTimeout(timer);
    };
  }, [isEntering, el, id, onEntered]);

  return (
    <div
      ref={setEl}
      className="chip-row"
      data-leaving={leaving ? "true" : undefined}
      data-entering={isEntering && !leaving ? "true" : undefined}
      // Not just pointer-events: a departing row shouldn't take keyboard focus
      // or be read out either. Its buttons may well be live again by now.
      inert={leaving || undefined}
    >
      <div className="chip-row-inner">
        <div className="chip-row-pad">
          <ChipLeavingContext.Provider value={parentLeaving || leaving}>{children}</ChipLeavingContext.Provider>
        </div>
      </div>
    </div>
  );
}
