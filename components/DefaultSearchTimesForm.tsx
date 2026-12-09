"use client";

import { useState } from "react";
import FiltersBuilder from "./FiltersBuilder";
import type { WeeklyHours } from "../lib/searchWindow";
import { buttonClass } from "../lib/buttonStyles";
import { useSaveState } from "../hooks/useSaveState";
import SaveIndicator from "./SaveIndicator";

export default function DefaultSearchTimesForm({ initialFilters }: { initialFilters: WeeklyHours | null }) {
  const [filters, setFilters] = useState<WeeklyHours>(initialFilters ?? {});
  // Same key-remount pattern as NewEventForm -- needed here too, since
  // "Reset" needs to force FiltersBuilder back to its own hardcoded
  // default, not just clear our own `filters` state.
  const [version, setVersion] = useState(0);
  const save = useSaveState();

  async function persist(value: WeeklyHours | null) {
    const attempt = save.start();
    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultSearchFilters: value }),
    });
    if (res.ok) attempt.ok();
    else attempt.fail();
  }

  function handleReset() {
    setFilters({});
    setVersion((v) => v + 1);
    persist(null);
  }

  return (
    <div>
      <FiltersBuilder key={version} initial={filters} onChange={setFilters} />
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => persist(filters)}
          disabled={save.saving}
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          {save.saving ? "Saving…" : "Save default"}
        </button>
        <button
          type="button"
          onClick={handleReset}
          disabled={save.saving}
          className="text-xs text-ink/50 hover:text-ink disabled:opacity-50"
        >
          Reset to app default
        </button>
        <SaveIndicator state={save.state} />
      </div>
    </div>
  );
}