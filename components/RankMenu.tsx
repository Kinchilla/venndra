"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import Caret from "./Caret";
import { ordinal } from "../lib/ordinal";

/**
 * The rank picker on a slot you've already voted for (#54): a pill button that
 * opens a small rounded menu of "1st choice ... Nth choice", plus "Remove vote".
 *
 * Custom rather than a native <select> because the OS draws a select's open
 * list itself -- on Windows a sharp-cornered rectangle no CSS can round -- and
 * it was the one visibly foreign element in the view. What that costs, and is
 * rebuilt here: keyboard operation (arrows, Home/End, Enter/Space, Escape,
 * Tab), listbox semantics for screen readers, and closing on an outside click.
 * What it gives up: the phone's native picker wheel, an acceptable trade for a
 * list capped at voteTopX (max 10) entries.
 *
 * Portalled to <body> with fixed positioning because the slot row and its
 * accordion both clip overflow (the accordion's height animation depends on
 * it), so a menu rendered in place would be cut off at the row's edge.
 */
export default function RankMenu({
  currentIndex,
  count,
  onSelect,
}: {
  /** 0-based position of this slot in the ballot. */
  currentIndex: number;
  /** How many picks the ballot holds -- the menu offers exactly that many ranks, so there are no gaps. */
  count: number;
  /** A new 0-based position, or null to remove the vote. */
  onSelect: (toIndex: number | null) => void;
}) {
  const [open, setOpen] = useState(false);
  // Keyboard highlight. Index `count` is the "Remove vote" entry.
  const [active, setActive] = useState(currentIndex);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; minWidth: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const id = useId();
  const optionId = (i: number) => `${id}-opt-${i}`;
  const total = count + 1;

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setPos(null); // so a reopen is hidden until re-placed, not shown at the old spot
    if (refocus) buttonRef.current?.focus();
  }, []);

  function openMenu() {
    setActive(currentIndex);
    setOpen(true);
  }

  function choose(i: number) {
    close(true);
    if (i === count) onSelect(null);
    else if (i !== currentIndex) onSelect(i);
  }

  // Positioned against the button on open, and kept there while the page
  // scrolls or resizes underneath it. Opens upward when there isn't room
  // for the list below.
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const b = buttonRef.current?.getBoundingClientRect();
      if (!b) return;
      const listHeight = listRef.current?.offsetHeight ?? 0;
      const gap = 6;
      const roomBelow = window.innerHeight - b.bottom;
      setPos(
        roomBelow < listHeight + gap + 8 && b.top > roomBelow
          ? { left: b.left, bottom: window.innerHeight - b.top + gap, minWidth: b.width }
          : { left: b.left, top: b.bottom + gap, minWidth: b.width }
      );
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  // Focus moves into the list on open so arrow keys work immediately; the
  // highlighted option is announced via aria-activedescendant. Keyed on
  // `placed`, not just `open`: the list is visibility:hidden until it has a
  // position, and a hidden element silently refuses focus -- keys then land
  // on the button, where Enter just toggles the menu shut.
  const placed = pos !== null;
  useEffect(() => {
    if (open && placed) listRef.current?.focus({ preventScroll: true });
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      const t = e.target as Node;
      if (listRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      close(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  function onButtonKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openMenu();
    }
  }

  function onListKeyDown(e: KeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive((a) => (a + 1) % total);
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive((a) => (a - 1 + total) % total);
        break;
      case "Home":
        e.preventDefault();
        setActive(0);
        break;
      case "End":
        e.preventDefault();
        setActive(total - 1);
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        choose(active);
        break;
      case "Escape":
        e.preventDefault();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={onButtonKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Your ranking for this time: ${ordinal(currentIndex + 1)} choice`}
        className="inline-flex items-center gap-2 rounded-full border border-teal bg-teal py-2 pl-4 pr-3.5 text-sm font-medium text-white"
      >
        ✓ {ordinal(currentIndex + 1)} choice
        <Caret up={open} />
      </button>

      {open &&
        createPortal(
          <ul
            ref={listRef}
            role="listbox"
            tabIndex={-1}
            aria-label="Rank this time"
            aria-activedescendant={optionId(active)}
            onKeyDown={onListKeyDown}
            // Hidden until placed, so it never flashes at the page's top-left.
            style={pos ? { position: "fixed", left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.minWidth } : { position: "fixed", visibility: "hidden" }}
            className="z-50 min-w-[10rem] rounded-xl border border-line bg-white py-1 text-sm shadow-lg outline-none"
          >
            {Array.from({ length: count }, (_, i) => (
              <li
                key={i}
                id={optionId(i)}
                role="option"
                aria-selected={i === currentIndex}
                onPointerEnter={() => setActive(i)}
                onClick={() => choose(i)}
                className={`mx-1 flex cursor-pointer items-center justify-between gap-4 rounded-lg px-3 py-1.5 ${
                  active === i ? "bg-teal/10" : ""
                } ${i === currentIndex ? "font-medium text-teal" : "text-ink/80"}`}
              >
                {ordinal(i + 1)} choice
                {i === currentIndex && <span aria-hidden="true">✓</span>}
              </li>
            ))}
            <li role="separator" className="my-1 border-t border-line" />
            <li
              id={optionId(count)}
              role="option"
              aria-selected={false}
              onPointerEnter={() => setActive(count)}
              onClick={() => choose(count)}
              className={`mx-1 cursor-pointer rounded-lg px-3 py-1.5 text-red-600/80 ${active === count ? "bg-red-50" : ""}`}
            >
              Remove vote
            </li>
          </ul>,
          document.body
        )}
    </>
  );
}
