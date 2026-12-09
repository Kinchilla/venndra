"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useClientValue } from "../hooks/useClientValue";
import { useSaveState } from "../hooks/useSaveState";
import { buttonClass } from "../lib/buttonStyles";
import { displayName } from "../lib/displayName";
import Avatar from "./Avatar";
import PhoneField from "./PhoneField";
import SaveIndicator from "./SaveIndicator";

export default function ProfileForm({
  initialName,
  initialTimezone,
  image,
  email,
  phone,
  phoneCountry,
  phoneVerified,
  canSendSms,
}: {
  initialName: string;
  initialTimezone: string;
  image: string | null;
  email: string | null;
  phone: string | null;
  phoneCountry: string | null;
  phoneVerified: boolean;
  canSendSms: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [timezone, setTimezone] = useState(initialTimezone);
  const save = useSaveState();

  // Modern browsers expose the full IANA timezone database via Intl -- no
  // need to hand-maintain a list. Computed via useClientValue (client-only,
  // after mount) rather than during render: Intl.supportedValuesOf reads
  // whatever tzdata snapshot ships with the current runtime, and Node's
  // server-side ICU version can genuinely disagree with the browser's own
  // on the exact spelling of a legacy-alias zone (e.g. the server returning
  // "Africa/Asmera" where the browser returns the now-canonical
  // "Africa/Asmara" for the same zone) -- computing this during SSR and
  // hydrating against a different browser-computed list crashes with a
  // hydration mismatch. Falls back to just the current value pre-mount (and
  // permanently, if the browser doesn't support supportedValuesOf at all --
  // older Safari), so there's nothing for the server-rendered markup to
  // disagree with in the first place.
  const timezones = useClientValue<string[]>(
    () => {
      try {
        const all = Intl.supportedValuesOf("timeZone") as string[];
        return all.includes(initialTimezone) ? all : [initialTimezone, ...all];
      } catch {
        return [initialTimezone]; // older Safari -- no supportedValuesOf at all
      }
    },
    [initialTimezone],
    [initialTimezone]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const attempt = save.start();

    const res = await fetch("/api/me", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, timezone }),
    });

    if (!res.ok) {
      attempt.fail();
      return;
    }
    attempt.ok();
    router.refresh();
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-2xl border border-line bg-white p-6">
      <div className="flex items-center gap-4">
        {/* Deliberately the live `name` state rather than initialName, so the
            initials track what's in the field as it's edited. */}
        {/* displayName rather than the raw field, so an account with no name
            set shows the same initial its friends see (the first letter of
            the address) instead of an empty circle. */}
        <Avatar image={image} name={displayName({ name, email })} size={56} />
        <p className="text-xs text-ink/40">
          Your picture comes from whichever account you signed in with — Venndra doesn't support uploading a
          separate one yet.
        </p>
      </div>

      {/* Not `required`. A display name is optional on purpose (issue #18):
          leaving it blank means friends and event attendees see the email
          address instead, which is a trade some people will happily make and
          none of Venndra's business to override. The hint below is what makes
          that a choice rather than a surprise -- it's the same message
          components/DisplayNameBanner carries, stated where the field is. */}
      <label className="mt-5 block text-sm">
        <span className="mb-1 block text-ink/60">Display name</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          className="w-full rounded-lg border border-line px-3 py-2"
        />
        <span className="mt-1 block text-xs text-ink/40">
          {name.trim()
            ? "What friends and event attendees see. It doesn't have to be your real name."
            : `Leave this blank and friends will see ${email ?? "your email address"} instead. A name doesn't have to be your real one — it just saves you from sharing your address.`}
        </span>
      </label>

      <label className="mt-4 block text-sm">
        <span className="mb-1 block text-ink/60">Timezone</span>
        <select
          value={timezone}
          onChange={(e) => setTimezone(e.target.value)}
          className="w-full rounded-lg border border-line px-3 py-2"
        >
          {timezones.map((tz) => (
            <option key={tz} value={tz}>
              {tz}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-xs text-ink/40">Used as the default when you create a new search.</span>
      </label>

      {/* Owns its own save, deliberately -- saving a number sends a text and
          resets its verified state, which is not something the profile's Save
          button should be able to do as a side effect of a timezone change. */}
      <PhoneField
        initialPhone={phone}
        initialCountry={phoneCountry}
        initialVerified={phoneVerified}
        canSend={canSendSms}
      />

      <div className="mt-5 flex items-center gap-3">
        <button
          type="submit"
          disabled={save.saving}
          className={buttonClass({ variant: "primary", size: "lg" })}
        >
          {save.saving ? "Saving…" : "Save"}
        </button>
        <SaveIndicator state={save.state} />
      </div>
    </form>
  );
}
