"use client";

import { Children, isValidElement, type ReactNode } from "react";
import Paginated from "./Paginated";
import { useSearchQuery } from "./Search";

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
 * `title` is optional for pages with a single unheaded section (/groups).
 */
export default function SearchableSection({
  title,
  titleExtra,
  headerAction,
  emptyText,
  className = "mt-10",
  children,
}: {
  title?: ReactNode;
  titleExtra?: ReactNode;
  headerAction?: ReactNode;
  emptyText: string;
  className?: string;
  children: ReactNode;
}) {
  const query = useSearchQuery().trim().toLowerCase();
  const items = Children.toArray(children);
  const filtered = query
    ? items.filter((item) => {
        const text = isValidElement(item) ? (item.props as Record<string, unknown>)["data-search-text"] : undefined;
        return typeof text === "string" && text.toLowerCase().includes(query);
      })
    : items;

  if (query && filtered.length === 0) return null;

  return (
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
      <div className={title !== undefined ? "mt-3 grid grid-cols-1 gap-2" : "grid grid-cols-1 gap-2"}>
        <Paginated>{filtered}</Paginated>
        {filtered.length === 0 && <p className="text-sm text-ink/50">{emptyText}</p>}
      </div>
    </section>
  );
}
