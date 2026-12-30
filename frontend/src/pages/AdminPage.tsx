import { AccountsPanel } from "../components/AccountsPanel";
import { FeedbackReview } from "../components/FeedbackReview";
import { IntegrationsPanel } from "../components/IntegrationsPanel";
import { ModerationPanel } from "../components/ModerationPanel";
import { OverviewPanel } from "../components/OverviewPanel";
import { SharesPanel } from "../components/SharesPanel";

/** The admin area: overview, integrations, accounts, shares, catalog
 * moderation, and feedback review — all superuser-only (the nav link and
 * the route guard enforce it too). v1.1.0 adds the overview card, the
 * accounts drill-down, and share revocation. */
export function AdminPage() {
  return (
    <div className="admin-page">
      <div className="card settings-section">
        <h1>Admin</h1>
        <p className="form-hint">
          Instance-wide tools: overview, integrations, accounts, shares, catalog
          moderation, and feedback.
        </p>
      </div>
      <OverviewPanel />
      <IntegrationsPanel />
      <AccountsPanel />
      <SharesPanel />
      <ModerationPanel />
      <FeedbackReview />
    </div>
  );
}
