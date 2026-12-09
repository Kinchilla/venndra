import { redirect } from "next/navigation";
import { prisma } from "../../lib/prisma";
import { connectErrorMessage } from "../../lib/authErrors";
import { hasUsableCalendar } from "../../lib/onboarding";
import { upcomingConfirmedWhere } from "../../lib/eventLifecycle";
import { smsConfigured } from "../../lib/sms";
import BackButton from "../../components/BackButton";
import ProfileForm from "../../components/ProfileForm";
import DefaultSearchTimesForm from "../../components/DefaultSearchTimesForm";
import { asWeeklyHours } from "../../lib/searchWindow";
import CalendarSourcesPanel from "../../components/CalendarSourcesPanel";
import ConnectedAccountsSection from "../../components/ConnectedAccountsSection";
import NotificationSettingsForm from "../../components/NotificationSettingsForm";
import LogoutButton from "../../components/LogoutButton";
import AccountManagement from "../../components/AccountManagement";
import Tabs from "../../components/Tabs";
import { currentUser } from "../../lib/session";

export default async function SettingsPage(
  props: {
    searchParams?: Promise<{ connectError?: string; needsCalendar?: string; tab?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const sessionUser = await currentUser();
  if (!sessionUser) redirect("/login?callbackUrl=/settings");

  const userId = sessionUser.id;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) redirect("/login");

  // The ?needsCalendar flag says how the user GOT here, not what's still true.
  // It sticks in the URL for the whole visit, so connecting a calendar has to
  // be able to clear the banner on its own -- ConnectAppleForm calls
  // router.refresh() on success, which re-runs this and flips the check.
  // Without the second half, the banner outlived the problem it described and
  // told someone who had just connected iCloud that they still hadn't.
  const showNeedsCalendar = !!searchParams?.needsCalendar && !(await hasUsableCalendar(userId));

  // Counted here rather than fetched by the section itself: it's one cheap
  // query on a page that's already doing several, and it means the delete
  // dialog can name a real number the instant it opens instead of opening
  // with a gap in the sentence while a request is in flight. Matches what
  // DELETE /api/me will actually cancel -- searches in progress plus
  // confirmed events still to come, never anything already past.
  const upcomingOrganizedCount = await prisma.event.count({
    where: { creatorId: userId, OR: [{ status: "SEARCHING" }, upcomingConfirmedWhere()] },
  });

  // Which tab to open on. An explicit ?tab= wins; otherwise a redirect that
  // came here about calendars opens on the calendars tab, so the banner above
  // the bar and the controls it's talking about are on screen together --
  // landing on Profile would tell someone to connect a calendar while showing
  // them a name field. The magic-link codes are excluded because they arrive
  // through the same param but have nothing to do with calendars (see
  // connectErrorMessage).
  const connectFailure =
    !!searchParams?.connectError && !["Verification", "EmailSignin"].includes(searchParams.connectError);
  const initialTab = searchParams?.tab ?? (searchParams?.needsCalendar || connectFailure ? "calendars" : "profile");

  return (
    <main className="mx-auto max-w-2xl px-6 py-12">
      <BackButton fallbackHref="/events" />
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Settings</h1>
        <LogoutButton />
      </div>

      {/*
        Both banners explain why the user is on a page they didn't navigate to
        themselves, so they belong together at the top -- above Profile, which
        is otherwise the first thing a redirected user sees -- and above the tab
        bar, so no tab can hide them.

        The error one used to live inside the Connected calendars section, on
        the reasoning that it was always about connecting an account and so
        belonged next to the buttons that retry it. That stopped being true
        twice over. It sat below Profile and Default search times, far enough
        down that someone bounced here by a failure could easily never scroll
        to the explanation; and /login now forwards magic-link codes
        (Verification, EmailSignin) through the same param, which have nothing
        to do with calendars at all.
      */}
      {searchParams?.connectError && (
        <p className="mt-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {connectErrorMessage(searchParams.connectError)}
        </p>
      )}

      {/* Set by /events/new when it turns away a user with no calendar. Says
          why they're on a page they didn't ask for -- a silent redirect to
          Settings otherwise just reads as a broken "New event" button. */}
      {showNeedsCalendar && (
        <p className="mt-6 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm text-ink/70">
          <span className="font-medium text-ink">Connect a calendar first.</span> Venndra builds a search by comparing
          your free time against everyone else&apos;s, so a search started without your calendar would suggest times you
          might not actually be free. Connect one below and the event form will open normally.
        </p>
      )}

      {/*
        Four tabs (#58). The banners above stay outside them on purpose, so a
        redirected user sees the explanation whichever tab they land on.

        Account used to be last on one long page, and that position was the
        whole of its de-emphasis. Tabs make every section one click away, so
        it now rests on two things: Account is still the last tab, and it's
        never the one the page opens on. Pushing the tab to the far end of the
        bar was tried and read as misaligned rather than as set apart. Still no
        box or colour on the section itself; see AccountManagement for why.
      */}
      <div className="mt-8">
        <Tabs
          label="Settings sections"
          initialTab={initialTab}
          tabs={[
            {
              id: "profile",
              label: "Profile",
              panel: (
                <div className="mt-6">
                  <ProfileForm
                    initialName={user.name ?? ""}
                    initialTimezone={user.timezone}
                    image={user.image}
                    email={user.email}
                    phone={user.phone}
                    phoneCountry={user.phoneCountry}
                    phoneVerified={!!user.phoneVerifiedAt}
                    // Read on the server, since the Twilio credentials must never
                    // reach the client -- the field only needs the yes/no.
                    canSendSms={smsConfigured()}
                  />
                </div>
              ),
            },
            {
              id: "calendars",
              label: "Calendars and Scheduling",
              panel: (
                <>
                  <section className="mt-6">
                    <h2 className="font-display text-lg font-semibold">Connected calendars</h2>
                    <p className="mt-1 text-sm text-ink/50">
                      Pick which calendars count toward your availability, and which one new events get added to.
                    </p>
                    <div className="mt-3">
                      <CalendarSourcesPanel />
                    </div>
                  </section>

                  <section className="mt-10">
                    <h2 className="font-display text-lg font-semibold">Connected accounts</h2>
                    <p className="mt-1 text-sm text-ink/50">
                      The accounts Venndra reads calendars from. Connect another below, or disconnect one, which
                      removes it from Venndra entirely.
                    </p>
                    <ConnectedAccountsSection />
                  </section>

                  <section className="mt-10">
                    <h2 className="font-display text-lg font-semibold">Default search times</h2>
                    <p className="mt-1 text-sm text-ink/50">
                      Set your own default for the "Only look at" filter on new searches, instead of the app's
                      built-in default (Mon–Fri, 6–10pm). Starting a search from a saved group still overrides this,
                      same as today.
                    </p>
                    <div className="mt-3">
                      <DefaultSearchTimesForm initialFilters={asWeeklyHours(user.defaultSearchFilters)} />
                    </div>
                  </section>
                </>
              ),
            },
            {
              id: "notifications",
              label: "Notifications",
              panel: (
                <div className="mt-6">
                  <p className="text-sm text-ink/50">Choose which activity emails you.</p>
                  <div className="mt-3">
                    <NotificationSettingsForm initialPrefs={user.notificationPrefs} />
                  </div>
                </div>
              ),
            },
            {
              id: "account",
              label: "Account",
              panel: (
                <div className="mt-6">
                  <p className="text-sm text-ink/50">
                    Pause your account to stop being added to new events for a while, or delete it from Venndra
                    entirely.
                  </p>
                  <AccountManagement
                    initialPaused={user.pausedAt !== null}
                    upcomingOrganizedCount={upcomingOrganizedCount}
                  />
                </div>
              ),
            },
          ]}
        />
      </div>
    </main>
  );
}