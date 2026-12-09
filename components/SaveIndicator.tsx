"use client";

import type { SaveState } from "../hooks/useSaveState";

/**
 * The visible half of useSaveState: a teal "Saved" that fades, or a red
 * error that stays. Size and colour are fixed here rather than per call
 * site -- that drift (text-sm in one form, text-xs in another) is what
 * issue #52 consolidated away.
 *
 * Shows nothing while saving. Every control this sits beside already says
 * so itself -- a button reading "Saving…", or a toggle that has flipped
 * optimistically -- and a second "Saving…" next to the first only adds noise.
 *
 * `id` scopes it to one row: with several rows sharing one useSaveState,
 * each row renders its own indicator and only the one whose control was
 * last used shows anything. Omit it when there's a single indicator.
 *
 * The span is always mounted, as a polite live region, so screen readers
 * announce "Saved" when it appears instead of only when they happen upon it.
 */
export default function SaveIndicator({
  state,
  id,
  className = "",
}: {
  state: SaveState;
  id?: string;
  className?: string;
}) {
  const mine = id === undefined || state.key === id;
  const visible = mine && (state.status === "saved" || state.status === "error");

  return (
    <span
      role="status"
      aria-live="polite"
      className={`text-xs transition-opacity duration-500 ${visible ? "opacity-100" : "opacity-0"} ${
        state.tone === "error" ? "text-red-600" : "text-teal"
      } ${className}`}
    >
      {mine ? state.message : null}
    </span>
  );
}
