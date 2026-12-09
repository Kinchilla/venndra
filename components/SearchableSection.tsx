"use client";

import { isValidElement, type ReactNode } from "react";
import ChipRow from "./ChipRow";
import Paginated from "./Paginated";
import { useSearchQuery } from "./Search";
import { useChipPresence } from "../hooks/useChipPresence";

/**
 * Filters a section's chips against the page's shared search query (see
 * Search.tsx), then hands the surviving chips to Paginated.
 *
 * Reads each chip's own `data-search-text` prop rather than taking a data
 * array, for the same reason Paginated does: the server component that owns
 * this list keeps owning it, and this component never learns its shape --
 * it just needs every chip wrapped in an element carrying that attribute.
 *
 * A section that's genuinely empty renders its heading and `emptyText`
 * either way -- that's unrelated to search. A section that only becomes
 * empty *because of* the active query hides entirely instead, heading
 * included: a bare "Confirmed" heading over nothing explains itself worse
 * than not being there.
 *
 * Chips the server stops rendering animate out rather than vanishing (#24) --
 * see hooks/useChipPresence for how, and components/ChipRow for the motion.
 *
 * `collapseWhenEmpty` is for sections that shouldn't exist at all when empty
 * (/events' Past and Cancelled). The page renders them unconditionally and
 * this hides them, so that losing the last chip -- or a Clear taking all of
 * them at once -- collapses the whole section, heading and all, as one unit,
 * rather than the server dropping it between frames.
 *
 * `title` is optional for pages with a single unheaded section (/groups).
 */
export default function SearchableSection({
  title,
  titleExtra,
  headerAction,
  emptyText,
  className = "mt-10",
  collapseWhenEmpty = false,
  children,
}: {
  title?: ReactNode;
  titleExtra?: ReactNode;
  headerAction?: ReactNode;
  emptyText: string;
  className?: string;
  collapseWhenEmpty?: boolean;
  children: ReactNode;
}) {
  const { items, leaving, entering, live, sectionAppear, emptyAppear, endLeave, endEnter, endAllLeaving } =
    useChipPresence(children);
  const query = useSearchQuery().trim().toLowerCase();
  const filtered = query
    ? items.filter((item) => {
        const text = isValidElement(item) ? (item.props as Record<string, unknown>)["data-search-text"] : undefined;
        return typeof text === "string" && text.toLowerCase().includes(query);
      })
    : items;

  if (query && filtered.length === 0) return null;

  // The section itself is the thing leaving. Its rows still play their own
  // fade inside it, but don't get to finish independently -- if one did, the
  // section would lose its last item and unmount mid-collapse. The section's
  // own end clears them all.
  const sectionLeaving = collapseWhenEmpty && live === 0;
  if (sectionLeaving && items.length === 0) return null;

  const section = (
    <section className={className}>
      {title !== undefined && (
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-display text-lg font-semibold">
            {title}
            {titleExtra}
          </h2>
          {headerAction}
        </div>
      )}
      <div className={title !== undefined ? "mt-3" : undefined}>
        <Paginated>
          {filtered.map((el) => {
            const key = String(el.key);
            return (
              <ChipRow
                key={key}
                id={key}
                leaving={leaving.has(key)}
                entering={entering.has(key)}
                onLeft={sectionLeaving ? undefined : endLeave}
                onEntered={endEnter}
              >
                {el}
              </ChipRow>
            );
          })}
        </Paginated>
        {filtered.length === 0 && (
          <ChipRow appear={emptyAppear}>
            <p className="text-sm text-ink/50">{emptyText}</p>
          </ChipRow>
        )}
      </div>
    </section>
  );

  if (!collapseWhenEmpty) return section;

  return (
    <ChipRow leaving={sectionLeaving} appear={sectionAppear} onLeft={endAllLeaving}>
      {section}
    </ChipRow>
  );
}
