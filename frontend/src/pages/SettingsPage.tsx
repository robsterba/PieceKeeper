import { useEffect, useState, type FormEvent } from "react";

import { ApiError } from "../api/client";
import { downloadExport } from "../api/collection";
import { HouseholdMembers } from "../components/HouseholdMembers";
import { ImportPanel } from "../components/ImportPanel";
import { MspPanel } from "../components/MspPanel";
import {
  getQuickAddMode,
  getReshelvePromptEnabled,
  setQuickAddMode,
  setReshelvePromptEnabled,
  type QuickAddMode,
} from "../prefs";
import { MEMBER_COLORS, MEMBER_COLOR_LABELS, memberColorVar } from "../memberColors";
import { useTheme } from "../theme/ThemeContext";
import { useAuth } from "../auth/AuthContext";
import {
  createWorkspace,
  leaveWorkspace,
  listWorkspaces,
  type WorkspaceOut,
} from "../api/workspaces";

/** Profile card: the display name household chips and member lists show, and
 * the check color (v0.20) — the color of this member's completed checks on a
 * shared shelf's covers grid. Empty name means "fall back to the email
 * prefix" — sending null clears it and the backend treats it as unset. */
function ProfileSection() {
  const { user, updateProfile } = useAuth();
  const [name, setName] = useState(user?.display_name ?? "");
  const [color, setColor] = useState<string | null>(user?.color ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateProfile({ display_name: name.trim() || null, color });
      setNotice("Profile saved.");
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not save the profile");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card settings-section">
      <h2>Profile</h2>
      <p className="form-hint">Shown on household chips and member lists.</p>
      <form className="form-row" onSubmit={onSave}>
        <label>
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={user?.email.split("@", 1)[0]}
            data-testid="display-name"
          />
        </label>
        <button type="submit" className="btn btn-secondary" disabled={busy}>
          Save profile
        </button>
      </form>
      <div className="color-picker" role="radiogroup" aria-label="Check color">
        <span className="form-hint">Check color:</span>
        {MEMBER_COLORS.map((key) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={color === key}
            className="color-swatch"
            style={{ background: memberColorVar(key) }}
            title={MEMBER_COLOR_LABELS[key]}
            data-testid={`color-${key}`}
            onClick={() => setColor(key)}
          />
        ))}
      </div>
      <p className="form-hint">
        Your completed checks on a shared shelf's covers grid use this color,
        so everyone can see who finished what at a glance. Green is the
        default look.
      </p>
      {notice ? (
        <p className="banner banner-ok" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Household section: create the shared catalog, or manage the one you are
 * in (members, invite link, sharing toggle, leaving). One household covers
 * the family case; the API supports more if ever needed. */
function HouseholdSection() {
  const { user } = useAuth();
  const [workspaces, setWorkspaces] = useState<WorkspaceOut[] | null>(null);
  const [householdName, setHouseholdName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listWorkspaces()
      .then(setWorkspaces)
      .catch((err) => setError(err instanceof ApiError ? err.detail : "Could not load households"));
  }, []);

  // A household means a true shared workspace — is_personal is viewer-relative
  // and also covers other people's shelves the viewer was invited into.
  const household = workspaces?.find((workspace) => workspace.is_shared) ?? null;

  async function onCreate(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await createWorkspace(householdName.trim() || "Our household");
      setWorkspaces((current) => [...(current ?? []), created]);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not create the household");
    } finally {
      setBusy(false);
    }
  }

  async function onLeave() {
    if (!household) return;
    if (
      !window.confirm(
        `Leave "${household.name}"? You lose access to its shared puzzles; your own completions stay yours.`,
      )
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await leaveWorkspace(household.id);
      setWorkspaces((current) => (current ?? []).filter((workspace) => workspace.id !== household.id));
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 409
          ? "Owners cannot leave their own household (deleting it is not supported yet)."
          : err instanceof ApiError
            ? err.detail
            : "Could not leave the household",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card settings-section">
      <h2>Household</h2>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {!workspaces ? (
        <p className="muted">Loading…</p>
      ) : household && user ? (
        <>
          <p className="form-hint">
            <strong>{household.name}</strong> — {household.member_count} member
            {household.member_count === 1 ? "" : "s"}. You both see the same collection and
            each other's completed puzzles; times and stats stay private to each person
            unless sharing is switched on below.
          </p>
          <HouseholdMembers workspaceId={household.id} currentUserId={user.id} />
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onLeave()}
              disabled={busy}
              data-testid="leave-household"
            >
              Leave household
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="form-hint">
            Share one collection with the people you puzzle with. Everyone logs their own
            completions and keeps their times private; the shared view shows who has
            finished what.
          </p>
          <form className="form-row" onSubmit={onCreate}>
            <label>
              Household name
              <input
                value={householdName}
                onChange={(e) => setHouseholdName(e.target.value)}
                placeholder="The Puzzle House"
                data-testid="household-name"
              />
            </label>
            <button type="submit" className="btn" disabled={busy} data-testid="create-household">
              {busy ? "Creating…" : "Create household"}
            </button>
          </form>
        </>
      )}
    </div>
  );
}

/** Quick Add panels (v0.9.x): what the Quick Add page shows — add by URL,
 * scan/enter a UPC, or both. A per-device preference, like the collection
 * view choice, since different devices may favor different flows. */
function QuickAddSection() {
  const [mode, setMode] = useState<QuickAddMode>(getQuickAddMode());

  function choose(next: QuickAddMode) {
    setMode(next);
    setQuickAddMode(next);
  }

  const choices: { value: QuickAddMode; label: string; hint: string }[] = [
    { value: "both", label: "Both", hint: "URL lookup and barcode scanning" },
    { value: "url", label: "Add by URL only", hint: "Paste a store link" },
    { value: "scan", label: "Scan / enter UPC only", hint: "Camera or manual barcode" },
  ];

  return (
    <div className="card settings-section">
      <h2>Quick Add options</h2>
      <p className="form-hint">What the Quick Add page shows.</p>
      {choices.map(({ value, label, hint }) => (
        <label key={value} className="choice-row">
          <input
            type="radio"
            name="quick-add-mode"
            value={value}
            checked={mode === value}
            onChange={() => choose(value)}
          />
          {label} <span className="muted">({hint})</span>
        </label>
      ))}
    </div>
  );
}

/** Collection data (v0.9.0): the CSV tools moved off the collection screen —
 * bulk moves are rare, so they live here with the rest of account
 * management. The import panel keeps its own card and heading. */
function DataSection() {
  return (
    <>
      <div className="card settings-section">
        <h2>Export</h2>
        <p className="form-hint">
          Download your collection as a CSV file — every puzzle with brand,
          title, pieces, status, notes, and tags.
        </p>
        <div className="form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void downloadExport("csv")}
          >
            Export CSV
          </button>
        </div>
      </div>
      <div className="settings-section">
        <ImportPanel />
      </div>
    </>
  );
}

/** Reshelve prompt toggle (v0.21): the "where does it live now?" question
 * after a completion logs. Turned off from the prompt itself; this is how it
 * comes back on. */
function ReshelveSection() {
  const [enabled, setEnabled] = useState(getReshelvePromptEnabled());
  return (
    <div className="card settings-section">
      <h2>After completions</h2>
      <p className="form-hint">
        When a solve is logged, ask where the puzzle lives now so shelving
        happens in one tap instead of a trip through edit.
      </p>
      <label className="choice-row">
        <input
          type="checkbox"
          checked={enabled}
          data-testid="reshelve-toggle"
          onChange={(event) => {
            setEnabled(event.target.checked);
            setReshelvePromptEnabled(event.target.checked);
          }}
        />
        Reshelve prompt
      </label>
    </div>
  );
}

/** Preferred dark variant picker (spec §10): Blue (default) / AMOLED Black.
 * Applies immediately when the app is currently in a dark theme.
 * Instance-wide tools (moderation, feedback, accounts) live in Admin. */
export function SettingsPage() {
  const { darkVariant, setDarkVariant } = useTheme();

  return (
    /* settings-page carries the compact density pass (v0.18), matching the
     * admin area's padding and spacing. */
    <div className="settings-page">
      <div className="card settings-section">
        <h1>Settings</h1>
        <h2>Preferred dark variant</h2>
        <p className="form-hint">
          The header toggle switches between light and this variant.
        </p>
        <label className="choice-row">
          <input
            type="radio"
            name="dark-variant"
            value="dark"
            checked={darkVariant === "dark"}
            onChange={() => setDarkVariant("dark")}
          />
          Blue (default)
        </label>
        <label className="choice-row">
          <input
            type="radio"
            name="dark-variant"
            value="amoled"
            checked={darkVariant === "amoled"}
            onChange={() => setDarkVariant("amoled")}
          />
          AMOLED Black
        </label>
      </div>
      <ProfileSection />
      <HouseholdSection />
      <MspPanel />
      <QuickAddSection />
      <ReshelveSection />
      <DataSection />
    </div>
  );
}
