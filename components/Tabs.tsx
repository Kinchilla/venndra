"use client";

import { KeyboardEvent, ReactNode, useId, useRef, useState } from "react";

export type Tab = {
  /** Stable id, and the value written to the URL's ?tab= param. */
  id: string;
  label: string;
  panel: ReactNode;
};

/**
 * WAI-ARIA tabs (role=tablist / tab / tabpanel), with the active tab mirrored
 * into a URL search param so a tab is linkable and survives a refresh.
 *
 * Every panel is rendered up front and the inactive ones are only `hidden`,
 * rather than switching by navigation. Panels are usually server-rendered
 * children handed in from a server component, so this keeps that page's data
 * flow untouched; switching is instant with no round trip; and anything typed
 * into one panel is still there after a look at another.
 *
 * The URL is updated with replaceState, not pushState: a tab is a view of one
 * page, not a page of its own, and pushing would make every Back button on the
 * site step through tabs before leaving.
 *
 * Keyboard follows the APG "automatic activation" pattern: arrows move and
 * select, Home/End jump to the ends, and only the selected tab is in the Tab
 * order (roving tabindex), so Tab from the bar goes straight into the panel.
 */
export default function Tabs({
  tabs,
  initialTab,
  param = "tab",
  label,
}: {
  tabs: Tab[];
  /** The tab to open on -- resolved by the caller, usually from searchParams. Falls back to the first. */
  initialTab?: string;
  param?: string;
  /** Accessible name for the tab bar. */
  label: string;
}) {
  const baseId = useId();
  const [active, setActive] = useState(
    tabs.some((t) => t.id === initialTab) ? initialTab! : tabs[0].id
  );
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  function select(id: string) {
    setActive(id);
    const url = new URL(window.location.href);
    url.searchParams.set(param, id);
    window.history.replaceState(window.history.state, "", url);
  }

  function onKeyDown(e: KeyboardEvent, index: number) {
    let next: number;
    if (e.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    else return;
    e.preventDefault();
    select(tabs[next].id);
    tabRefs.current[next]?.focus();
  }

  return (
    <>
      <div role="tablist" aria-label={label} className="flex flex-wrap gap-2 border-b border-line pb-3">
        {tabs.map((tab, i) => {
          const selected = tab.id === active;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(tab.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`rounded-full px-3 py-1.5 text-sm font-medium transition ${
                selected ? "bg-teal text-white" : "text-ink/60 hover:bg-ink/5 hover:text-ink"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${baseId}-panel-${tab.id}`}
          aria-labelledby={`${baseId}-tab-${tab.id}`}
          hidden={tab.id !== active}
          // Focusable so screen-reader and keyboard users can land on a panel
          // whose first content isn't itself focusable (a heading, a blurb).
          tabIndex={0}
          className="rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-teal/40"
        >
          {tab.panel}
        </div>
      ))}
    </>
  );
}
