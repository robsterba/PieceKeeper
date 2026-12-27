import { Link } from "react-router-dom";

import { loanDurationOut, type CollectionItemOut } from "../api/collection";
import { useAuth } from "../auth/AuthContext";
import { CompletedBy } from "./CompletedBy";
import { PuzzleImage } from "./PuzzleImage";
import { StatusBadge } from "./StatusBadge";

/** Collection card (style spec §9.1): 4px status-colored left stripe.
 * v0.9.0: always the image-forward grid card — the old compact list variant
 * was replaced by the minimized covers view (MiniCard). */
export function ItemCard({ item }: { item: CollectionItemOut }) {
  const { user } = useAuth();
  const { puzzle } = item;
  return (
    <Link
      to={`/items/${item.id}`}
      className={`item-card item-card-${item.status} item-card-grid`}
    >
      <PuzzleImage puzzle={puzzle} />
      <div className="item-card-body">
        <div className="item-card-head">
          <span className="item-card-title">{puzzle.title}</span>
          <StatusBadge status={item.status} />
        </div>
        <div className="item-card-meta">
          <span>{puzzle.brand}</span>
          <span>
            {puzzle.piece_count.toLocaleString()} pieces
            {puzzle.pack_index != null
              ? puzzle.pack_label
                ? ` — ${puzzle.pack_label}`
                : ` — part ${puzzle.pack_index} of ${puzzle.pack_size}`
              : ""}
          </span>
        </div>
        {item.borrower ? (
          <div className="item-card-meta">
            Lent to {item.borrower}
            {item.lent_out_at ? ` — ${loanDurationOut(item.lent_out_at)}` : ""}
          </div>
        ) : null}
        <CompletedBy item={item} currentUserId={user?.id} />
        {item.completions_count > 0 ? (
          <div className="item-card-meta muted">
            Solved {item.completions_count} time{item.completions_count === 1 ? "" : "s"}
          </div>
        ) : null}
      </div>
    </Link>
  );
}
