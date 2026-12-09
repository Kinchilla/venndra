import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "../../lib/prisma";
import { buttonClass } from "../../lib/buttonStyles";
import { asWeeklyHours } from "../../lib/searchWindow";
import { sortByName } from "../../lib/sortByName";
import { displayName } from "../../lib/displayName";
import BackButton from "../../components/BackButton";
import GroupChip from "../../components/GroupChip";
import Search from "../../components/Search";
import SearchableSection from "../../components/SearchableSection";
import ConnectCalendarBanner from "../../components/ConnectCalendarBanner";
import DisplayNameBanner from "../../components/DisplayNameBanner";
import { currentUser } from "../../lib/session";

export default async function GroupsPage() {
  const sessionUser = await currentUser();
  if (!sessionUser) redirect("/login");
  const userId = sessionUser.id;

  const unsortedGroups = await prisma.savedGroup.findMany({
    where: { userId },
  });
  // Alphabetical by the group's own name (#17) -- see lib/sortByName for why
  // this runs in memory rather than as a Prisma `orderBy`.
  const groups = sortByName(unsortedGroups, (g) => g.name);

  const allEmails = [...new Set(groups.flatMap((g) => g.emails))];
  const users = allEmails.length
    ? await prisma.user.findMany({
        where: { email: { in: allEmails } },
        select: { id: true, email: true, name: true, image: true },
      })
    : [];
  const byEmail = new Map(users.map((u) => [u.email, u]));

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <BackButton fallbackHref="/events" />
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Groups</h1>
        <Link href="/groups/new" className={buttonClass({ variant: "primary" })}>
          + New group
        </Link>
      </div>

      <ConnectCalendarBanner />

      <DisplayNameBanner />

      <Search placeholder="Search groups…" total={groups.length}>
        <SearchableSection className="mt-8" emptyText="No saved groups yet.">
          {groups.map((g) => {
            const members = g.emails.map((email) => ({
              email,
              userId: byEmail.get(email)?.id ?? null,
              name: byEmail.get(email)?.name ?? null,
              image: byEmail.get(email)?.image ?? null,
            }));
            // The group's own name plus its members' names -- per #26, the
            // member names are arguably the more useful half of this match.
            const searchText = [g.name, ...members.map(displayName)].join(" ");
            return (
              <div key={g.id} data-search-text={searchText}>
                <GroupChip id={g.id} name={g.name} members={members} filters={asWeeklyHours(g.defaultFilters) ?? {}} />
              </div>
            );
          })}
        </SearchableSection>
      </Search>
    </main>
  );
}
