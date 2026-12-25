import { Link } from "react-router-dom";

import type { CollectionItemOut } from "../api/collection";
import { useAuth } from "../auth/AuthContext";
import { CompletedByNames } from "./CompletedBy";
import { StatusBadge } from "./StatusBadge";

/** Sort keys the backend supports (list_items order map). */
export type CollectionSort =
  | "created_desc"
  | "created_asc"
  | "title_asc"
  | "pieces_desc"
  | "pieces_asc";

interface Column {
  key: string;
  label: string;
  className?: string;
  // Clicking cycles the sort; aria-sort reflects the active one.
  next: (sort: CollectionSort) => CollectionSort;
  active: (sort: CollectionSort) => "ascending" | "descending" | false;
}

const COLUMNS: Column[] = [
  {
    key: "title",
    label: "Title",
    next: () => "title_asc",
    active: (s) => (s === "title_asc" ? "ascending" : false),
  },
  { key: "brand", label: "Brand", next: (s) => s, active: () => false },
  {
    key: "pieces",
    label: "Pieces",
    next: (s) => (s === "pieces_desc" ? "pieces_asc" : "pieces_desc"),
    active: (s) => (s === "pieces_asc" ? "ascending" : s === "pieces_desc" ? "descending" : false),
  },
  { key: "status", label: "Status", next: (s) => s, active: () => false },
  { key: "household", label: "Completed by", next: (s) => s, active: () => false },
  {
    key: "borrower",
    label: "Lent to",
    className: "col-borrower",
    next: (s) => s,
    active: () => false,
  },
  {
    key: "added",
    label: "Added",
    className: "col-added",
    next: (s) => (s === "created_asc" ? "created_desc" : "created_asc"),
    active: (s) => (s === "created_asc" ? "ascending" : s === "created_desc" ? "descending" : false),
  },
];

/** Table view (v0.5.0): dense sortable rows for working sessions. Headers
 * map onto the backend's sort options, so paging and filters stay
 * consistent; Brand/Status/Lent to render unsorted. */
export function ItemsTable({
  items,
  sort,
  onSortChange,
}: {
  items: CollectionItemOut[];
  sort: CollectionSort;
  onSortChange: (sort: CollectionSort) => void;
}) {
  const { user } = useAuth();
  return (
    <div className="collection-table-wrap">
      <table className="collection-table">
        <thead>
          <tr>
            {COLUMNS.map((column) => {
              const direction = column.active(sort);
              return (
                <th
                  key={column.key}
                  className={column.className}
                  aria-sort={direction || "none"}
                >
                  <button
                    type="button"
                    className="table-sort"
                    onClick={() => onSortChange(column.next(sort))}
                  >
                    {column.label}
                    {direction === "ascending" ? " ▲" : direction === "descending" ? " ▼" : ""}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>
                <Link to={`/items/${item.id}`}>{item.puzzle.title}</Link>
              </td>
              <td>{item.puzzle.brand}</td>
              <td>{item.puzzle.piece_count.toLocaleString()}</td>
              <td>
                <StatusBadge status={item.status} />
              </td>
              <td>
                {item.household.some((member) => member.user_id !== user?.id) ? (
                  <span data-testid="completed-by">
                    <CompletedByNames household={item.household} currentUserId={user?.id} />
                  </span>
                ) : null}
              </td>
              <td className="col-borrower">{item.borrower ?? ""}</td>
              <td className="col-added">
                {new Date(item.created_at).toLocaleDateString()}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
