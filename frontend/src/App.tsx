import { Navigate, Route, Routes } from "react-router-dom";

import { useAuth } from "./auth/AuthContext";
import { AppShell } from "./components/AppShell";
import { AddItemPage } from "./pages/AddItemPage";
import { AdminPage } from "./pages/AdminPage";
import { CatalogDetailPage } from "./pages/CatalogDetailPage";
import { CatalogPage } from "./pages/CatalogPage";
import { CollectionPage } from "./pages/CollectionPage";
import { InviteLandingPage } from "./pages/InviteLandingPage";
import { ItemDetailPage } from "./pages/ItemDetailPage";
import { LoginPage } from "./pages/LoginPage";
import { LogCompletionPage } from "./pages/LogCompletionPage";
import { RegisterPage } from "./pages/RegisterPage";
import { RecommendationsPage } from "./pages/RecommendationsPage";
import { QuickAddPage } from "./pages/QuickAddPage";
import { SharedViewPage } from "./pages/SharedViewPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SpeedPage } from "./pages/SpeedPage";
import { StatsPage } from "./pages/StatsPage";
import { TimerPage } from "./pages/TimerPage";

function Protected({ children }: { children: React.ReactElement }) {
  const { user, ready } = useAuth();
  if (!ready) return null;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

/** Superuser-only routes: everyone else bounces to their collection. */
function AdminOnly({ children }: { children: React.ReactElement }) {
  const { user, ready } = useAuth();
  if (!ready) return null;
  if (!user?.is_superuser) return <Navigate to="/" replace />;
  return children;
}

function PublicOnly({ children }: { children: React.ReactElement }) {
  const { user, ready } = useAuth();
  if (!ready) return null;
  if (user) return <Navigate to="/" replace />;
  return children;
}

export default function App() {
  return (
    <AppShell>
      <Routes>
        <Route
          path="/"
          element={
            <Protected>
              <CollectionPage />
            </Protected>
          }
        />
        <Route
          path="/items/new"
          element={
            <Protected>
              <AddItemPage />
            </Protected>
          }
        />
        <Route
          path="/quick-add"
          element={
            <Protected>
              <QuickAddPage />
            </Protected>
          }
        />
        {/* The nav link was "Scan" before Quick Add; keep the old path working. */}
        <Route path="/scan" element={<Navigate to="/quick-add" replace />} />
        <Route
          path="/items/:id"
          element={
            <Protected>
              <ItemDetailPage />
            </Protected>
          }
        />
        <Route
          path="/items/:id/log"
          element={
            <Protected>
              <LogCompletionPage />
            </Protected>
          }
        />
        <Route
          path="/stats"
          element={
            <Protected>
              <StatsPage />
            </Protected>
          }
        />
        <Route
          path="/discover"
          element={
            <Protected>
              <RecommendationsPage />
            </Protected>
          }
        />
        {/* v1.1 community catalog browse: the shared entry list and the
            per-entry detail page (stats for every member; moderation
            affordances rendered only for superusers). */}
        <Route
          path="/catalog"
          element={
            <Protected>
              <CatalogPage />
            </Protected>
          }
        />
        <Route
          path="/catalog/:id"
          element={
            <Protected>
              <CatalogDetailPage />
            </Protected>
          }
        />
        <Route
          path="/timer"
          element={
            <Protected>
              <TimerPage />
            </Protected>
          }
        />
        <Route
          path="/speed"
          element={
            <Protected>
              <SpeedPage />
            </Protected>
          }
        />
        <Route
          path="/login"
          element={
            <PublicOnly>
              <LoginPage />
            </PublicOnly>
          }
        />
        <Route
          path="/register"
          element={
            <PublicOnly>
              <RegisterPage />
            </PublicOnly>
          }
        />
        <Route
          path="/settings"
          element={
            <Protected>
              <SettingsPage />
            </Protected>
          }
        />
        <Route
          path="/admin"
          element={
            <AdminOnly>
              <AdminPage />
            </AdminOnly>
          }
        />
        {/* Public read-only share links (plan §12): valid logged out or in. */}
        <Route path="/share/:token" element={<SharedViewPage />} />
        {/* Household invite links: the page itself routes logged-out
            visitors to register (with the token) or login (with a return
            trip), and logged-in users accept in place. */}
        <Route path="/invite/:token" element={<InviteLandingPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}
