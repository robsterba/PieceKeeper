import { useRef, type KeyboardEvent } from "react";

import { useSearchParams } from "react-router-dom";

import { AccountsPanel } from "../components/AccountsPanel";
import { FeedbackReview } from "../components/FeedbackReview";
import { IntegrationsPanel } from "../components/IntegrationsPanel";
import { ModerationPanel } from "../components/ModerationPanel";
import { OverviewPanel } from "../components/OverviewPanel";
import { SharesPanel } from "../components/SharesPanel";

/** The admin tabs (v1.1.1): admin work is desktop-first, so the sections
 * that used to stack into one very long page each get their own tab.
 * Only the active tab's panel mounts — the page stays light, and every
 * visit refetches, which suits a working view. */
const TABS = [
  { id: "overview", label: "Overview" },
  { id: "catalog", label: "Catalog" },
  { id: "accounts", label: "Accounts" },
  { id: "shares", label: "Shares" },
  { id: "integrations", label: "Integrations" },
  { id: "feedback", label: "Feedback" },
] as const;

type TabId = (typeof TABS)[number]["id"];

/** The active tab rides in the URL (?tab=accounts) so refresh, back, and
 * bookmarks land where the admin left off; overview is the bare /admin. */
function tabFromUrl(param: string | null): TabId {
  return TABS.some((tab) => tab.id === param) ? (param as TabId) : "overview";
}

/** The admin area: overview, catalog moderation, accounts, shares,
 * integrations, and feedback review — all superuser-only (the nav link and
 * the route guard enforce it too) — one tab at a time. */
export function AdminPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const active = tabFromUrl(searchParams.get("tab"));
  const tabsRef = useRef<HTMLDivElement>(null);

  function select(id: TabId) {
    setSearchParams(id === "overview" ? {} : { tab: id });
  }

  /** Roving-tabindex arrow keys, the standard tablist behavior: left and
   * right move (and select), Home and End jump to the ends. */
  function onTablistKeyDown(event: KeyboardEvent) {
    const index = TABS.findIndex((tab) => tab.id === active);
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    const target = tabsRef.current?.querySelectorAll<HTMLButtonElement>("[role='tab']")[next];
    target?.focus();
    select(TABS[next].id);
  }

  return (
    <div className="admin-page">
      <div className="card settings-section">
        <h1>Admin</h1>
        <p className="form-hint">
          Instance-wide tools: overview, catalog moderation, accounts,
          shares, integrations, and feedback.
        </p>
        <div
          className="admin-tabs"
          role="tablist"
          aria-label="Admin sections"
          ref={tabsRef}
          onKeyDown={onTablistKeyDown}
        >
          {TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`admin-tab-${tab.id}`}
              aria-selected={tab.id === active}
              aria-controls="admin-tabpanel"
              tabIndex={tab.id === active ? 0 : -1}
              className={`admin-tab${tab.id === active ? " admin-tab-active" : ""}`}
              onClick={() => select(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>
      <div
        id="admin-tabpanel"
        role="tabpanel"
        aria-labelledby={`admin-tab-${active}`}
        tabIndex={-1}
      >
        {active === "overview" ? <OverviewPanel /> : null}
        {active === "catalog" ? <ModerationPanel /> : null}
        {active === "accounts" ? <AccountsPanel /> : null}
        {active === "shares" ? <SharesPanel /> : null}
        {active === "integrations" ? <IntegrationsPanel /> : null}
        {active === "feedback" ? <FeedbackReview /> : null}
      </div>
    </div>
  );
}
