import { useSyncExternalStore } from "react";

export type Mode = "system" | "dark" | "light";

export type TextStyle = "colorful" | "tinted" | "editorial" | "plain";

export interface Settings {
  mode: Mode;
  darkTheme: string;
  lightTheme: string;
  density: "comfortable" | "compact";
  chatWidth: "default" | "narrow" | "wide" | "full";
  /** the conversation's text in px; null follows the density */
  textSize: number | null;
  /** the colors of headings, bold and code in the agent's words */
  textStyle: TextStyle;
  /** the message that ends an agent's work is set apart from the ones between its steps */
  markFinal: boolean;
  showThinking: boolean;
  /** work blocks (tool calls) start open */
  expandWork: boolean;
  /** how the session list is grouped */
  groupBy: "date" | "project" | "none";
  /** where Resume went last time: "new" for a new Rex session, a Rex session's id, or "app:<terminal>" */
  resumeTarget: string;
  sidebarWidth: number;
  /** the profiles the list shows; empty for all */
  profileFilter: string[];
}

const KEY = "logbook.settings";

const DEFAULTS: Settings = {
  mode: "system", darkTheme: "codex", lightTheme: "codex", density: "comfortable", chatWidth: "default",
  textSize: null, textStyle: "colorful", markFinal: true,
  showThinking: true, expandWork: false, groupBy: "date", resumeTarget: "new", sidebarWidth: 340, profileFilter: [],
};

let current: Settings = (() => {
  try {
    const { rexTarget, ...saved } = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings> & { rexTarget?: string };
    return { ...DEFAULTS, ...(rexTarget === undefined ? {} : { resumeTarget: rexTarget }), ...saved };
  } catch { return { ...DEFAULTS }; }
})();
const listeners = new Set<() => void>();
const dark = window.matchMedia("(prefers-color-scheme: dark)");

export function resolvedMode(settings = current): "dark" | "light" {
  return settings.mode === "system" ? (dark.matches ? "dark" : "light") : settings.mode;
}

export const TEXT_SIZES = { min: 12, max: 24 };
/** what the density alone makes the conversation's text (--fs-chat in styles/tokens.css) */
const densitySize = (settings: Settings): number => settings.density === "compact" ? 14 : 15;
export const textSize = (settings = current): number => settings.textSize ?? densitySize(settings);

/** One step larger or smaller, or 0 for the density's own size. */
export function stepTextSize(step: -1 | 0 | 1): void {
  updateSettings({ textSize: step === 0 ? null : Math.max(TEXT_SIZES.min, Math.min(TEXT_SIZES.max, textSize() + step)) });
}

export function applyToDocument(settings = current): void {
  const root = document.documentElement;
  const mode = resolvedMode(settings);
  root.dataset.theme = mode;
  root.dataset.palette = mode === "dark" ? settings.darkTheme : settings.lightTheme;
  root.dataset.density = settings.density;
  if (settings.chatWidth === "default") delete root.dataset.chatWidth; else root.dataset.chatWidth = settings.chatWidth;
  root.dataset.markdownStyle = settings.textStyle;
  root.style.setProperty("--chat-scale", String(textSize(settings) / densitySize(settings)));
  root.style.setProperty("--sidebar-w", `${settings.sidebarWidth}px`);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg-panel").trim());
}

dark.addEventListener("change", () => { applyToDocument(); listeners.forEach((listener) => listener()); });

export function updateSettings(change: Partial<Settings>): void {
  current = { ...current, ...change };
  localStorage.setItem(KEY, JSON.stringify(current));
  applyToDocument();
  listeners.forEach((listener) => listener());
}

export function getSettings(): Settings { return current; }

export function useSettings(): Settings {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => current);
}
