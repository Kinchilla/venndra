"use client";

import { useEffect, useRef } from "react";

/**
 * Re-runs `refresh` so a page notices what OTHER people did while it was
 * open: when the tab comes back into view or the window regains focus, and
 * every `intervalMs` while it stays in view. Nothing runs on mount -- the caller already fetches once
 * when the page loads, and doubling that would be a wasted request.
 *
 * Written for the vote tally on an event's results page. Two people voting
 * at the same time each saw only their own ballot until they reloaded,
 * because the page fetched votes at load and after its own saves and at no
 * other time. A live connection (WebSocket, a hosted push service) would fix
 * that instantly, but it is a lot of machinery for a friend group's poll and
 * fits Vercel's serverless functions badly. Polling a cheap endpoint while
 * someone is actually looking gets within seconds of the same result.
 *
 * PAUSED WHILE HIDDEN. A background tab polls nothing: the interval only
 * ticks while `document.visibilityState` is "visible", and coming back into
 * view refreshes immediately rather than waiting out the remainder of an
 * interval. So the cost is bounded by how long people actually look at the
 * page, not how long they leave it open.
 *
 * ONLY FOR CHEAP READS. Don't point this at anything that reads calendars
 * (the availability route): that is slow and rate-limited by three
 * providers, and refreshing it on a timer for every open tab would spend
 * those limits on nothing.
 *
 * `refresh` can be a fresh closure every render; the latest one is always
 * the one called, so the caller needn't wrap it in useCallback.
 */
export function useRefreshWhileVisible(refresh: () => void, opts: { intervalMs: number; enabled: boolean }) {
  const { intervalMs, enabled } = opts;
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  });

  useEffect(() => {
    if (!enabled) return;

    let timer: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const start = () => {
      stop();
      timer = setInterval(() => latest.current(), intervalMs);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        latest.current();
        start();
      } else {
        stop();
      }
    };

    // Two windows side by side are both "visible", so switching between them
    // fires no visibilitychange. Focus catches that: clicking into the window
    // you want to check refreshes it. Switching browser TABS fires both
    // events, so that costs one duplicate request -- harmless for a cheap read.
    const onFocus = () => latest.current();

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, intervalMs]);
}
