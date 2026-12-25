/**
 * Resuming a session in a terminal app. Every one of them is given the same thing to run, a small
 * script: go to the session's folder, run the resume command through the person's own interactive
 * shell (so aliases work), and leave a shell open there when the agent ends.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TerminalApp } from "../shared/types.ts";
import { CACHE_DIR, shellQuote } from "./profiles.ts";
import { HOME } from "./util.ts";

interface Terminal extends TerminalApp {
  /** what starts it with a script */
  run(script: string): string[];
}

/** `-n`: a new instance, as these take a command only when they start */
const macApp = (id: string, name: string, args: (script: string) => string[]): Terminal => ({ id, name, run: (script) => ["open", "-na", name, "--args", ...args(script)] });

/** Terminal and iTerm open a .command file themselves, which needs no permission to control another app. */
const MAC: Terminal[] = [
  macApp("ghostty", "Ghostty", (script) => ["--quit-after-last-window-closed=true", "-e", script]),
  { id: "iterm", name: "iTerm", run: (script) => ["open", "-a", "iTerm", script] },
  macApp("wezterm", "WezTerm", (script) => ["start", "--", script]),
  macApp("kitty", "kitty", (script) => [script]),
  macApp("alacritty", "Alacritty", (script) => ["-e", script]),
  { id: "terminal", name: "Terminal", run: (script) => ["open", "-a", "Terminal", script] },
];

const LINUX: Terminal[] = [
  { id: "ghostty", name: "Ghostty", run: (script) => ["ghostty", "-e", script] },
  { id: "wezterm", name: "WezTerm", run: (script) => ["wezterm", "start", "--", script] },
  { id: "kitty", name: "kitty", run: (script) => ["kitty", script] },
  { id: "alacritty", name: "Alacritty", run: (script) => ["alacritty", "-e", script] },
  { id: "gnome-terminal", name: "GNOME Terminal", run: (script) => ["gnome-terminal", "--", script] },
  { id: "konsole", name: "Konsole", run: (script) => ["konsole", "-e", script] },
  { id: "x-terminal-emulator", name: "Terminal", run: (script) => ["x-terminal-emulator", "-e", script] },
];

const installed = (terminal: Terminal): boolean => process.platform === "darwin"
  ? ["/Applications", join(HOME, "Applications"), "/System/Applications/Utilities"].some((dir) => existsSync(join(dir, `${terminal.name}.app`)))
  : Bun.which(terminal.id) !== null;

const available = (): Terminal[] => (process.platform === "darwin" ? MAC : process.platform === "linux" ? LINUX : []).filter(installed);

/** The terminals on this computer; the one Logbook was started from comes first. */
export function terminalApps(): TerminalApp[] {
  const from = (process.env.TERM_PROGRAM ?? "").toLowerCase().replace(/^apple_/, "").replace(/\.app$/, "");
  return available().map(({ id, name }) => ({ id, name })).sort((a, b) => Number(b.id === from) - Number(a.id === from));
}

export const personShell = (): string => {
  const shell = process.env.SHELL;
  return shell && /\/(zsh|bash|fish)$/.test(shell) && existsSync(shell) ? shell : ["/bin/zsh", "/bin/bash", "/bin/sh"].find(existsSync) ?? "/bin/sh";
};

export function resumeScript(cwd: string, command: string, shell = personShell()): string {
  return ["#!/bin/sh", 'rm -f "$0"', `cd ${shellQuote(existsSync(cwd) ? cwd : HOME)} || exit 1`, `${shellQuote(shell)} -ic ${shellQuote(command)}`, `exec ${shellQuote(shell)} -i`, ""].join("\n");
}

export async function resumeInTerminal(id: string, cwd: string, command: string): Promise<{ ok: boolean; message: string }> {
  const terminal = available().find((app) => app.id === id);
  if (terminal === undefined) return { ok: false, message: "That terminal isn't installed on this computer." };
  const dir = join(CACHE_DIR, "resume");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const script = join(dir, `resume-${Date.now().toString(36)}.command`);
  writeFileSync(script, resumeScript(cwd, command), { mode: 0o700 });
  chmodSync(script, 0o700);
  try {
    const proc = Bun.spawn(terminal.run(script), { stdout: "ignore", stderr: "pipe", stdin: "ignore" });
    proc.unref();
    // `open` answers at once; a Linux terminal runs on for as long as its window is open
    const code = await Promise.race([proc.exited, Bun.sleep(1500).then(() => 0)]);
    if (code !== 0) return { ok: false, message: (await new Response(proc.stderr).text()).trim() || `${terminal.name} didn't open.` };
    return { ok: true, message: `Opened in ${terminal.name}.` };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
