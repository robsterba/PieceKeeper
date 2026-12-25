/** Member check colors (v0.20): one palette key per person, chosen in
 * Settings. The keys mirror the backend's MEMBER_COLORS (auth.models) — the
 * backend validates and stores them; the frontend owns the visual mapping
 * (CSS variables in theme/tokens.css, set per light/dark theme).
 *
 * "green" is in the palette so choosing it is explicit, but it renders the
 * same --success-strong as an unset color — the default single check stays
 * exactly what it was before the feature. */

export const MEMBER_COLORS = ["green", "blue", "purple", "rose", "amber", "teal"] as const;

export type MemberColor = (typeof MEMBER_COLORS)[number];

export const MEMBER_COLOR_LABELS: Record<MemberColor, string> = {
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  rose: "Rose",
  amber: "Amber",
  teal: "Teal",
};

function isMemberColor(value: string | null | undefined): value is MemberColor {
  return (MEMBER_COLORS as readonly string[]).includes(value ?? "");
}

/** CSS fill for a member's completed check / dot. Unset or unknown keys
 * render the default success green — a legacy or garbage value must never
 * blank the check. */
export function memberColorVar(color: string | null | undefined): string {
  return isMemberColor(color) && color !== "green"
    ? `var(--member-${color})`
    : "var(--success-strong)";
}
