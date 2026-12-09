import { redirect } from "next/navigation";
import Link from "next/link";
import { buttonClass } from "../../lib/buttonStyles";
import { loadFriendLists, type FriendListEntry } from "../../lib/friends";
import { displayName } from "../../lib/displayName";
import BackButton from "../../components/BackButton";
import FriendChip from "../../components/FriendChip";
import Search from "../../components/Search";
import SearchableSection from "../../components/SearchableSection";
import ConnectCalendarBanner from "../../components/ConnectCalendarBanner";
import DisplayNameBanner from "../../components/DisplayNameBanner";
import { currentUser } from "../../lib/session";

export default async function FriendsPage() {
  const sessionUser = await currentUser();
  if (!sessionUser) redirect("/login");
  // Shared with GET /api/friends, which returns these same three lists over
  // HTTP (#30). Both used to build them out of the same two queries and the
  // same three-way partition, written out twice.
  const { friends, pendingSent, pendingReceived } = await loadFriendLists(sessionUser.id);

  const total = friends.length + pendingSent.length + pendingReceived.length;

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <BackButton fallbackHref="/" />
      <div className="flex items-center justify-between">
        <h1 className="font-display text-2xl font-semibold">Friends</h1>
        <Link href="/friends/new" className={buttonClass({ variant: "primary" })}>
          + Add friend
        </Link>
      </div>

      <ConnectCalendarBanner />

      <DisplayNameBanner />

      <Search placeholder="Search friends…" total={total}>
        <FriendSection title="Friends" entries={friends} kind="friend" />
        <FriendSection title="Sent requests" entries={pendingSent} kind="sent" />
        <FriendSection title="Received requests" entries={pendingReceived} kind="received" />
      </Search>
    </main>
  );
}

function FriendSection({
  title,
  entries,
  kind,
}: {
  title: string;
  entries: FriendListEntry[];
  kind: "friend" | "sent" | "received";
}) {
  return (
    <SearchableSection title={title} emptyText="Nothing here yet.">
      {entries.map((e) => (
        // Email is part of the match text but never the label FriendChip
        // renders -- same rule #6 settled for FriendPicker: matching an
        // address the searcher already typed, about their own friend,
        // discloses nothing new; displaying one does.
        <div key={e.friendshipId} data-search-text={`${displayName(e.user)} ${e.user.email ?? ""}`}>
          <FriendChip friendshipId={e.friendshipId} user={e.user} kind={kind} />
        </div>
      ))}
    </SearchableSection>
  );
}
