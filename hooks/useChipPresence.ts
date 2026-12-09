"use client";

import { Children, isValidElement, useCallback, useState, type ReactElement, type ReactNode } from "react";

type State = {
  // The `children` this state was last reconciled against.
  source: ReactNode;
  // Current children plus anything still on its way out, in display order.
  merged: ReactElement[];
  leaving: Set<string>;
  entering: Set<string>;
  // How many of `merged` are real, current children.
  live: number;
  // Set at the moments a placeholder should grow in rather than snap in:
  // a hidden section getting its first chip back, or a list running out.
  sectionAppear: boolean;
  emptyAppear: boolean;
};

const keyOf = (el: ReactElement) => String(el.key);

function elementsOf(children: ReactNode): ReactElement[] {
  return Children.toArray(children).filter(isValidElement);
}

/**
 * Keeps a chip on screen after the server has stopped rendering it, so that it
 * can animate out.
 *
 * The lists on /friends, /events and /groups are server-rendered: a chip goes
 * because `router.refresh()` re-renders the page without it, so there is no
 * client-side moment when the row still exists and could be animated. This
 * hook makes one. When a key disappears from `children` it keeps the last
 * element it saw for that key, in the position it held, and reports it as
 * `leaving` until the row calls `endLeave`.
 *
 * Doing it here rather than in each chip -- holding itself visible and
 * animating *before* calling router.refresh() -- means no chip needs to know
 * about animation at all, and the moment a row starts leaving is exactly the
 * moment the server's answer commits, which is where hooks/usePendingAction
 * already draws the line.
 *
 * Keys that newly appear are reported as `entering`. That's a chip moving in
 * from another section (an accepted request, a cancelled event) -- the other
 * half of the same motion. Only a change in `children` counts: search
 * filtering and paging happen downstream of this and never animate.
 *
 * Reconciliation happens during render, not in an effect, so the ghost is in
 * the same commit as the refresh and there is never a frame without it.
 */
export function useChipPresence(children: ReactNode) {
  const [state, setState] = useState<State>(() => {
    const merged = elementsOf(children);
    return {
      source: children,
      merged,
      leaving: new Set(),
      entering: new Set(),
      live: merged.length,
      sectionAppear: false,
      emptyAppear: false,
    };
  });

  let current = state;
  if (children !== state.source) {
    current = reconcile(state, children);
    setState(current);
  }

  const endLeave = useCallback((key: string) => {
    setState((s) => {
      if (!s.leaving.has(key)) return s;
      const leaving = new Set(s.leaving);
      leaving.delete(key);
      const merged = s.merged.filter((el) => keyOf(el) !== key);
      return { ...s, merged, leaving, emptyAppear: merged.length === 0 };
    });
  }, []);

  const endEnter = useCallback((key: string) => {
    setState((s) => {
      if (!s.entering.has(key)) return s;
      const entering = new Set(s.entering);
      entering.delete(key);
      return { ...s, entering };
    });
  }, []);

  // Drops every departing row at once -- for when something around them has
  // already finished hiding them (a whole section collapsing).
  const endAllLeaving = useCallback(() => {
    setState((s) => {
      if (s.leaving.size === 0) return s;
      return { ...s, merged: s.merged.filter((el) => !s.leaving.has(keyOf(el))), leaving: new Set() };
    });
  }, []);

  return {
    items: current.merged,
    leaving: current.leaving,
    entering: current.entering,
    live: current.live,
    sectionAppear: current.sectionAppear,
    emptyAppear: current.emptyAppear,
    endLeave,
    endEnter,
    endAllLeaving,
  };
}

function reconcile(prev: State, children: ReactNode): State {
  const current = elementsOf(children);
  const currentKeys = new Set(current.map(keyOf));
  const previousKeys = new Set(prev.merged.map(keyOf));

  // Everything previously on screen that isn't in the new children -- newly
  // removed or already leaving -- becomes a ghost, anchored to whatever stood
  // just before it so it stays in place. Anchoring to the previous entry
  // rather than an index means two removals in a row, or a removal next to
  // one still collapsing, still keep their order.
  const ghostsAfter = new Map<string | null, ReactElement[]>();
  let anchor: string | null = null;
  for (const el of prev.merged) {
    const key = keyOf(el);
    if (!currentKeys.has(key)) {
      const list = ghostsAfter.get(anchor) ?? [];
      list.push(el);
      ghostsAfter.set(anchor, list);
    }
    anchor = key;
  }

  const merged: ReactElement[] = [];
  const leaving = new Set<string>();
  const placeGhosts = (after: string | null) => {
    for (const ghost of ghostsAfter.get(after) ?? []) {
      merged.push(ghost);
      leaving.add(keyOf(ghost));
      placeGhosts(keyOf(ghost));
    }
  };
  placeGhosts(null);
  for (const el of current) {
    merged.push(el);
    placeGhosts(keyOf(el));
  }
  // An anchor that vanished without being on screen can't happen -- every
  // anchor came from prev.merged, and those are all either current or ghosts.

  const entering = new Set([...prev.entering].filter((k) => currentKeys.has(k)));
  for (const k of currentKeys) if (!previousKeys.has(k)) entering.add(k);

  return {
    source: children,
    merged,
    leaving,
    entering,
    live: current.length,
    sectionAppear: prev.merged.length === 0 && current.length > 0,
    emptyAppear: false,
  };
}
