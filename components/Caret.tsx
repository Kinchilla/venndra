"use client";

/**
 * The disclosure caret, shared by the slot chips and the expand/collapse
 * controls under each group so every "there's more below" affordance in this
 * view is literally the same mark. Points down by default and flips up when
 * `up` is set; inherits colour from its parent, so it picks up the button's
 * hover state for free.
 */
export default function Caret({ up = false, className = "" }: { up?: boolean; className?: string }) {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      className={`transition-transform ${up ? "rotate-180" : ""} ${className}`}
      aria-hidden="true"
    >
      <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
