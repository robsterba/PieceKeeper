/** Per-device UI preferences (localStorage, like the collection view choice):
 * the Quick Add page shows the panels the puzzler actually uses. */

export type QuickAddMode = "both" | "url" | "scan";

const QUICK_ADD_KEY = "piecekeeper-quick-add";

export function getQuickAddMode(): QuickAddMode {
  const saved = window.localStorage.getItem(QUICK_ADD_KEY);
  return saved === "url" || saved === "scan" ? saved : "both";
}

export function setQuickAddMode(mode: QuickAddMode): void {
  window.localStorage.setItem(QUICK_ADD_KEY, mode);
}

/** Reshelve prompt (v0.21): "where does it live now?" after a completion
 * logs. Default on — the prompt is the feature; one Skip keeps it for next
 * time, the checkbox (or the Settings switch) turns it off for good. */
const RESHELVE_KEY = "piecekeeper-reshelve-prompt";

export function getReshelvePromptEnabled(): boolean {
  return window.localStorage.getItem(RESHELVE_KEY) !== "off";
}

export function setReshelvePromptEnabled(enabled: boolean): void {
  window.localStorage.setItem(RESHELVE_KEY, enabled ? "on" : "off");
}
