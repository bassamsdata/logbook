import { useSyncExternalStore } from "react";

export type Mode = "system" | "dark" | "light";

export interface Settings {
  mode: Mode;
  darkTheme: string;
  lightTheme: string;
  density: "comfortable" | "compact";
  chatWidth: "default" | "narrow" | "wide" | "full";
  showThinking: boolean;
  /** work blocks (tool calls) start open */
  expandWork: boolean;
  /** how the session list is grouped */
  groupBy: "date" | "project" | "none";
  /** the Rex session a Resume goes to last time ("new" for a new one) */
  rexTarget: string;
  sidebarWidth: number;
  /** the profiles the list shows; empty for all */
  profileFilter: string[];
}

const KEY = "logbook.settings";

const DEFAULTS: Settings = {
  mode: "system", darkTheme: "codex", lightTheme: "codex", density: "comfortable", chatWidth: "default",
  showThinking: true, expandWork: false, groupBy: "date", rexTarget: "new", sidebarWidth: 340, profileFilter: [],
};

let current: Settings = (() => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings> }; } catch { return { ...DEFAULTS }; }
})();
const listeners = new Set<() => void>();
const dark = window.matchMedia("(prefers-color-scheme: dark)");

export function resolvedMode(settings = current): "dark" | "light" {
  return settings.mode === "system" ? (dark.matches ? "dark" : "light") : settings.mode;
}

export function applyToDocument(settings = current): void {
  const root = document.documentElement;
  const mode = resolvedMode(settings);
  root.dataset.theme = mode;
  root.dataset.palette = mode === "dark" ? settings.darkTheme : settings.lightTheme;
  root.dataset.density = settings.density;
  if (settings.chatWidth === "default") delete root.dataset.chatWidth; else root.dataset.chatWidth = settings.chatWidth;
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
