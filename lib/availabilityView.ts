/**
 * The app-wide switch between the two results pages: the original slot list,
 * and the availability-windows day cards. Decided 2026-12-10, so the windows
 * redesign can be reverted without losing anything built after it -- which a
 * git revert can't do. Reverting means setting AVAILABILITY_VIEW=slots in
 * Vercel and redeploying.
 *
 * Read on the server only (no NEXT_PUBLIC_ prefix), and anything other than
 * "windows" means slots: an unset or mistyped variable falls back to the page
 * that has been in use longest.
 *
 * In development, `?view=slots` or `?view=windows` on an event's URL
 * overrides it, so the two can be compared side by side without restarting
 * the server. Ignored in production, where the switch is meant to be one
 * decision for everyone.
 *
 * Temporary by design: once windows have proven themselves, delete this, the
 * slot branch of EventResults, and the slot fields the endpoints still return.
 */
export type AvailabilityView = "slots" | "windows";

export function availabilityView(override?: string): AvailabilityView {
  if (process.env.NODE_ENV !== "production" && (override === "slots" || override === "windows")) return override;
  return process.env.AVAILABILITY_VIEW === "windows" ? "windows" : "slots";
}
