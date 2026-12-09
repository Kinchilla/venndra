"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

const SearchContext = createContext("");

/**
 * One search box for a whole page, shared with every section underneath it
 * through context rather than prop drilling -- the box lives above all the
 * sections, but the match decision happens inside each one (see
 * components/SearchableSection.tsx), and context is the one channel that
 * reaches there without the page itself (a server component) having to hold
 * client state.
 *
 * Stays out of the way below the threshold, same reasoning as Paginated's
 * "a pager under three friends is noise": `total` is the page's count across
 * every section, since there's one box for all of them, not one per section.
 */
export default function Search({
  children,
  placeholder,
  total,
  threshold = 5,
}: {
  children: ReactNode;
  placeholder: string;
  total: number;
  threshold?: number;
}) {
  const [query, setQuery] = useState("");

  return (
    <SearchContext.Provider value={query}>
      {total > threshold && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="mt-8 w-full rounded-lg border border-line px-3 py-2 text-sm"
        />
      )}
      {children}
    </SearchContext.Provider>
  );
}

export function useSearchQuery(): string {
  return useContext(SearchContext);
}
