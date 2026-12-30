import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { ErrorBoundary } from "./ErrorBoundary";
import { FeedbackDialog } from "./FeedbackDialog";
import {
  BookOpenIcon,
  CompassIcon,
  GaugeIcon,
  GearIcon,
  PlusIcon,
  PuzzleIcon,
  ShieldIcon,
} from "./icons";
import { ThemeToggle } from "../theme/ThemeToggle";
import { VersionBadge } from "./VersionBadge";

/** App chrome (spec §7): sticky header; app title + version badge in
 * header-left; actions right-aligned. v0.19: nav links carry icons; the
 * text drops away on phone widths (each keeps its accessible name). */
export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();

  return (
    <>
      <header className="app-header">
        <div className="header-left">
          <Link to="/" className="app-title">
            <img src="/logo.jpeg" alt="" width="32" height="32" className="app-logo" />
            PieceKeeper
          </Link>
          <VersionBadge />
        </div>
        <div className="header-actions">
          {user ? (
            <>
              <Link to="/" className="nav-link" aria-label="Collection">
                <PuzzleIcon />
                <span className="nav-text">Collection</span>
              </Link>
              {/* v1.1: the shared catalog browse — every scanned puzzle,
                  member-facing, between your shelf and what to build next. */}
              <Link to="/catalog" className="nav-link" aria-label="Catalog">
                <BookOpenIcon />
                <span className="nav-text">Catalog</span>
              </Link>
              <Link to="/discover" className="nav-link" aria-label="Discover">
                <CompassIcon />
                <span className="nav-text">Discover</span>
              </Link>
              {/* The fast path, visually called out: a filled accent button
                  rather than a header text link. */}
              <Link to="/quick-add" className="btn nav-link" aria-label="Quick Add">
                <PlusIcon />
                <span className="nav-text">Quick Add</span>
              </Link>
              <Link to="/speed" className="nav-link" aria-label="Speed">
                <GaugeIcon />
                <span className="nav-text">Speed</span>
              </Link>
              <Link to="/settings" className="nav-link" aria-label="Settings">
                <GearIcon />
                <span className="nav-text">Settings</span>
              </Link>
              {user?.is_superuser ? (
                <Link to="/admin" className="nav-link" aria-label="Admin">
                  <ShieldIcon />
                  <span className="nav-text">Admin</span>
                </Link>
              ) : null}
              <FeedbackDialog />
              <button type="button" className="btn-secondary btn" onClick={() => void logout()}>
                Log out
              </button>
            </>
          ) : (
            <Link to="/login">Log in</Link>
          )}
          <ThemeToggle />
        </div>
      </header>
      <main>
        <ErrorBoundary>{children}</ErrorBoundary>
      </main>
    </>
  );
}
