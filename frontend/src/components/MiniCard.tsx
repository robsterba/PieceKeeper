import { Link } from "react-router-dom";

import type { CollectionItemOut } from "../api/collection";
import { useAuth } from "../auth/AuthContext";
import { memberColorVar } from "../memberColors";
import { PuzzleImage } from "./PuzzleImage";

function CheckIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 8.6 6.4 12 13 4.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The traded-away marker (v0.24): an out-of-the-box arrow on a dimmed
 * cover, so the shelf reads "gone" at a glance. */
function GoneIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M10 3h3v3M13 3 7.5 8.5M6 3H4.5A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13h7a1.5 1.5 0 0 0 1.5-1.5V10"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The completed checks on a covers tile (v0.20): one colored circle per
 * household member who finished it — blue and purple side by side answer
 * "who has done this one?" at a glance. Colors are each member's Settings
 * choice; an unset color renders the default green. A manually completed
 * status with no logged completions keeps the single neutral check.
 *
 * v0.24: keyed off the permanent completed_at record, not the status —
 * trading away dims the cover but the checks keep showing who solved it.
 * The status fallback covers any path that stamps status without the
 * record. */
function CompletedChecks({ item }: { item: CollectionItemOut }) {
  const { user } = useAuth();
  const members = item.household;
  return (
    <span className="mini-card-badges">
      {members.length === 0 ? (
        <span className="mini-card-badge" role="img" aria-label="Completed">
          <CheckIcon />
        </span>
      ) : (
        members.map((member) => {
          const name = member.user_id === user?.id ? "You" : member.display_name;
          return (
            <span
              key={member.user_id}
              className="mini-card-badge"
              role="img"
              aria-label={`Completed by ${name}`}
              title={name}
              style={{ background: memberColorVar(member.color) }}
            >
              <CheckIcon />
            </span>
          );
        })
      )}
    </span>
  );
}

/** Minimized collection tile (v0.9.0): just the box image with a green
 * completed check in the corner — the scan-your-shelf-at-a-glance view.
 * Everything else stays one tap away on the item page. */
export function MiniCard({ item }: { item: CollectionItemOut }) {
  const gone = item.status === "traded_away";
  return (
    <Link
      to={`/items/${item.id}`}
      className={`mini-card${gone ? " mini-card-gone" : ""}`}
    >
      <PuzzleImage puzzle={item.puzzle} />
      {gone ? (
        <span
          className="mini-card-gone-badge"
          role="img"
          aria-label="Traded away"
          title="Traded away"
        >
          <GoneIcon />
        </span>
      ) : null}
      {item.completed_at != null || item.status === "completed" ? (
        <CompletedChecks item={item} />
      ) : null}
    </Link>
  );
}
