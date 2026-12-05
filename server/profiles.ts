/**
 * Profiles: each agent state directory found on this machine, and the command that resumes its
 * sessions. Found by looking (~/.claude*, ~/.codex*, pi, OpenCode), named after the alias or
 * script that sets CLAUDE_CONFIG_DIR / CODEX_HOME to it, and overridden by the config file.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentKind, Profile } from "../shared/types.ts";
import { expandHome, HOME, record, str, tildify } from "./util.ts";

export const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "logbook");
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");
export const CACHE_DIR = join(process.env.XDG_CACHE_HOME ?? join(HOME, ".cache"), "logbook");

export interface Config {
  port: number;
  /** profiles added or overridden by hand; matched to a found one by id or home */
  profiles: Partial<Profile>[];
  /** ids of profiles not to show */
  disabled: string[];
  rex: { activate_app: boolean };
}

const DEFAULT_CONFIG: Config = { port: 7420, profiles: [], disabled: [], rex: { activate_app: true } };

export function loadConfig(): Config {
  try {
    const raw = record(JSON.parse(readFileSync(CONFIG_PATH, "utf8")));
    return {
      port: typeof raw.port === "number" ? raw.port : DEFAULT_CONFIG.port,
      profiles: Array.isArray(raw.profiles) ? raw.profiles.map(record) as Partial<Profile>[] : [],
      disabled: Array.isArray(raw.disabled) ? raw.disabled.filter((id): id is string => typeof id === "string") : [],
      rex: { activate_app: record(raw.rex).activate_app !== false },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(config: Config): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n");
}

export const AGENT_NAMES: Record<AgentKind, string> = { claude: "Claude Code", codex: "Codex", pi: "Pi", opencode: "OpenCode" };
const DEFAULT_COMMAND: Record<AgentKind, string> = { claude: "claude", codex: "codex", pi: "pi", opencode: "opencode" };
export const DEFAULT_RESUME: Record<AgentKind, string> = {
  claude: "{command} --resume {id}",
  codex: "{command} resume {id}",
  pi: "{command} --session {path}",
  opencode: "{command} --session {id}",
};

const isDir = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** A path as a shell line spells it: quotes, ~, $HOME and ${HOME} resolved. */
function shellPath(raw: string): string {
  const unquoted = raw.replace(/^["']|["']$/g, "");
  return expandHome(unquoted.replace(/^\$\{?HOME\}?/, "~")).replace(/\/+$/, "");
}

/**
 * Commands that start an agent with its own state directory: an alias in a shell's startup file
 * (`alias claude-work="CLAUDE_CONFIG_DIR=~/.claude-work claude"`) or a small script on the PATH
 * (`export CODEX_HOME="$HOME/.codex-glm"`). Maps the directory to the command's name.
 */
function launchers(): Map<string, string> {
  const found = new Map<string, string>();
  const variable = /\b(CLAUDE_CONFIG_DIR|CODEX_HOME|PI_CODING_AGENT_DIR)=("[^"]+"|'[^']+'|[^\s;]+)/;
  for (const rc of [".zshrc", ".bashrc", ".bash_profile", ".zprofile", ".profile", ".aliases", ".config/fish/config.fish"]) {
    let text: string;
    try { text = readFileSync(join(HOME, rc), "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (/^\s*#/.test(line)) continue;
      const alias = /^\s*alias\s+([\w.-]+)\s*=?\s*(["'])(.*)\2/.exec(line) ?? /^\s*alias\s+([\w.-]+)\s+(["'])(.*)\2/.exec(line);
      if (alias === null) continue;
      const set = variable.exec(alias[3]!);
      if (set !== null) found.set(shellPath(set[2]!), alias[1]!);
    }
  }
  for (const bin of [join(HOME, ".local/bin"), join(HOME, "bin")]) {
    let names: string[];
    try { names = readdirSync(bin); } catch { continue; }
    for (const name of names) {
      const path = join(bin, name);
      try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size > 64 * 1024) continue;
        const text = readFileSync(path, "utf8");
        if (!text.startsWith("#!")) continue;
        const set = variable.exec(text);
        if (set !== null && !found.has(shellPath(set[2]!))) found.set(shellPath(set[2]!), name);
      } catch { continue; }
    }
  }
  return found;
}

function suffixLabel(agent: AgentKind, home: string, command: string): string {
  const base = basename(home);
  const suffix = agent === "claude" ? base.replace(/^\.claude-?/, "") : agent === "codex" ? base.replace(/^\.codex-?/, "") : "";
  const name = AGENT_NAMES[agent];
  if (suffix.length === 0) return command !== DEFAULT_COMMAND[agent] ? `${name} · ${command}` : name;
  return command !== DEFAULT_COMMAND[agent] && command !== suffix && command !== `${DEFAULT_COMMAND[agent]}-${suffix}` ? `${name} · ${suffix} (${command})` : `${name} · ${suffix}`;
}

export function detectProfiles(): Profile[] {
  const commands = launchers();
  const profiles: Profile[] = [];
  const add = (agent: AgentKind, home: string, id: string): void => {
    if (profiles.some((profile) => profile.home === home)) return;
    const command = commands.get(home) ?? (id === agent ? DEFAULT_COMMAND[agent] : DEFAULT_COMMAND[agent]);
    profiles.push({ id, agent, label: suffixLabel(agent, home, command), home, command, resume: DEFAULT_RESUME[agent], source: "detected", enabled: true });
  };
  let entries: string[] = [];
  try { entries = readdirSync(HOME); } catch { /* no home */ }
  const homes = (prefix: string) => entries.filter((name) => name === prefix || name.startsWith(`${prefix}-`)).sort();
  for (const name of homes(".claude")) if (isDir(join(HOME, name, "projects"))) add("claude", join(HOME, name), name.slice(1));
  for (const name of homes(".codex")) if (isDir(join(HOME, name, "sessions"))) add("codex", join(HOME, name), name.slice(1));
  for (const env of [process.env.CLAUDE_CONFIG_DIR]) if (env && isDir(join(env, "projects"))) add("claude", env.replace(/\/+$/, ""), `claude-${basename(env).replace(/^\./, "")}`);
  for (const env of [process.env.CODEX_HOME]) if (env && isDir(join(env, "sessions"))) add("codex", env.replace(/\/+$/, ""), `codex-${basename(env).replace(/^\./, "")}`);
  const pi = process.env.PI_CODING_AGENT_DIR ?? join(HOME, ".pi", "agent");
  if (isDir(join(pi, "sessions"))) add("pi", pi, "pi");
  const opencode = join(process.env.XDG_DATA_HOME ?? join(HOME, ".local", "share"), "opencode", "opencode.db");
  if (existsSync(opencode)) add("opencode", opencode, "opencode");
  return profiles;
}

const AGENTS: AgentKind[] = ["claude", "codex", "pi", "opencode"];

/** The detected profiles with the config's overrides and additions applied. */
export function resolveProfiles(config: Config): Profile[] {
  const profiles = detectProfiles();
  for (const override of config.profiles) {
    const home = typeof override.home === "string" ? expandHome(override.home).replace(/\/+$/, "") : undefined;
    const existing = profiles.find((profile) => (override.id !== undefined && profile.id === override.id) || (home !== undefined && profile.home === home));
    if (existing !== undefined) {
      Object.assign(existing, Object.fromEntries(Object.entries(override).filter(([key, value]) => value !== undefined && key !== "source")), home !== undefined ? { home } : {});
      existing.source = "config";
    } else if (home !== undefined && AGENTS.includes(override.agent as AgentKind)) {
      const agent = override.agent as AgentKind;
      const command = str(override.command) ?? DEFAULT_COMMAND[agent];
      profiles.push({
        id: str(override.id) ?? `${agent}-${basename(home).replace(/^\./, "")}`, agent, home, command,
        label: str(override.label) ?? suffixLabel(agent, home, command), resume: str(override.resume) ?? DEFAULT_RESUME[agent],
        source: "config", enabled: true,
      });
    }
  }
  for (const profile of profiles) profile.enabled = !config.disabled.includes(profile.id);
  return profiles;
}

export const describeHome = (profile: Profile): string => tildify(profile.home);

/** A POSIX shell word. */
export const shellQuote = (word: string): string => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;

export function resumeCommand(profile: Profile, session: { id: string; path: string; cwd: string | null }): string {
  return profile.resume
    .replaceAll("{command}", profile.command)
    .replaceAll("{id}", shellQuote(session.id))
    .replaceAll("{path}", shellQuote(session.path))
    .replaceAll("{cwd}", shellQuote(session.cwd ?? HOME));
}
