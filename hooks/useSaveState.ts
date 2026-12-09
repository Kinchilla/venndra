"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * How long "Saved" stays fully visible before it fades. One number for the
 * whole app, on purpose (issue #52): the acknowledgement used to be written
 * by hand per form, and the copies had already drifted apart in size and in
 * whether they had an error state at all. A vote and a profile save should
 * acknowledge themselves the same way, so the timing lives here and nowhere
 * else.
 */
export const SAVED_VISIBLE_MS = 2000;

export const DEFAULT_SAVE_ERROR = "Couldn't save — try again.";

export type SaveStatus = "idle" | "saving" | "saved" | "error";

export type SaveState = {
  status: SaveStatus;
  /**
   * What the indicator says. Deliberately outlives `status` going back to
   * "idle": the text has to stay put while it fades, or it would vanish
   * instantly and the fade would animate an empty span.
   */
  message: string | null;
  /** Colour of `message`, kept alongside it for the same reason. */
  tone: "saved" | "error";
  /** Which control the last save belonged to -- a slot, a calendar, a trigger. */
  key: string | null;
};

/**
 * The acknowledgement half of a save's lifecycle: idle → saving → saved
 * (fades after SAVED_VISIBLE_MS) or error (stays until the next attempt).
 * usePendingAction owns the other half -- keeping the button inactive until
 * the change lands -- and the two compose: AccountManagement's pause uses both.
 *
 *     const save = useSaveState();
 *     const attempt = save.start(rowId);   // rowId optional
 *     const res = await fetch(...);
 *     res.ok ? attempt.ok() : attempt.fail("Couldn't …");
 *
 * Render it with <SaveIndicator state={save.state} id={rowId} />.
 *
 * Why `start` hands back its own ok/fail rather than the hook exposing
 * setters: instant-save controls can be clicked faster than the server
 * answers. Two clicks on the same row race, and the slower first response
 * must not overwrite the second's result -- so each attempt can only settle
 * itself, and only while it is still the latest one for its key. Attempts
 * on *different* keys are independent resources (two calendars), so the
 * last to settle is what shows, wherever it is.
 */
export function useSaveState() {
  const [state, setState] = useState<SaveState>({ status: "idle", message: null, tone: "saved", key: null });
  const latest = useRef(new Map<string | null, number>());
  const seq = useRef(0);

  useEffect(() => {
    if (state.status !== "saved") return;
    const timer = setTimeout(
      () => setState((s) => (s.status === "saved" ? { ...s, status: "idle" } : s)),
      SAVED_VISIBLE_MS
    );
    return () => clearTimeout(timer);
  }, [state]);

  const start = useCallback((key: string | null = null) => {
    const id = ++seq.current;
    latest.current.set(key, id);
    // Keeps the previous message so it fades out rather than blinking off.
    setState((s) => ({ ...s, status: "saving" }));

    const isLatest = () => latest.current.get(key) === id;
    return {
      ok() {
        if (isLatest()) setState({ status: "saved", message: "Saved", tone: "saved", key });
      },
      fail(message: string = DEFAULT_SAVE_ERROR) {
        if (isLatest()) setState({ status: "error", message, tone: "error", key });
      },
    };
  }, []);

  return {
    state,
    /** A request is in flight -- for a Save button's label and `disabled`. */
    saving: state.status === "saving",
    start,
  };
}
