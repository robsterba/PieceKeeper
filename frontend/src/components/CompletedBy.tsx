import { Fragment } from "react";

import type { CollectionItemOut } from "../api/collection";
import { memberColorVar } from "../memberColors";

type MemberCompletion = CollectionItemOut["household"][number];

/** "Dec 28" style — the household indicator shows dates, never times. */
function shortDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** One member's dot in their chosen color (v0.20) — the same color as their
 * completed check on the covers grid, so "the blue one is Rob" reads the
 * same everywhere. Unset colors render the default green. */
export function MemberDot({ color }: { color: string | null | undefined }) {
  return (
    <span
      className="member-dot"
      aria-hidden="true"
      style={{ background: memberColorVar(color) }}
    />
  );
}

/** One member's chip: color dot + "You (Dec 1)" / "Sam (Dec 28)". */
function MemberName({
  member,
  currentUserId,
}: {
  member: MemberCompletion;
  currentUserId: string | undefined;
}) {
  const name =
    member.user_id === currentUserId
      ? `You (${shortDate(member.last_finished_at)})`
      : `${member.display_name} (${shortDate(member.last_finished_at)})`;
  return (
    <span className="completed-by-member">
      <MemberDot color={member.color} />
      {name}
    </span>
  );
}

/** "You (Dec 1) · Sam (Dec 28)" — the always-visible household view: who has
 * finished this puzzle and when, dates only, each name led by their color
 * dot. Times never appear here; they ride the per-member share_stats opt-in
 * instead. */
export function CompletedByNames({
  household,
  currentUserId,
}: {
  household: MemberCompletion[];
  currentUserId: string | undefined;
}) {
  return household.map((member, index) => (
    <Fragment key={member.user_id}>
      {index > 0 ? " · " : null}
      <MemberName member={member} currentUserId={currentUserId} />
    </Fragment>
  ));
}

/** Shared collection indicator (v0.8.0). Hidden when only the current user
 * appears — solo shelves already say "Solved N times", and the indicator
 * exists to answer "have one or both of us finished this?". */
export function CompletedBy({
  item,
  currentUserId,
}: {
  item: CollectionItemOut;
  currentUserId: string | undefined;
}) {
  const others = item.household.filter((member) => member.user_id !== currentUserId);
  if (others.length === 0) return null;
  return (
    <div className="item-card-meta muted" data-testid="completed-by">
      Completed by{" "}
      <CompletedByNames household={item.household} currentUserId={currentUserId} />
    </div>
  );
}
