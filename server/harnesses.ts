/**
 * What Logbook knows of each agent (harness): where it keeps its sessions, what moves that place,
 * and the command that resumes one.
 *
 *   Claude Code  ~/.claude/projects            moved by CLAUDE_CONFIG_DIR
 *   Codex        ~/.codex/sessions             moved by CODEX_HOME
 *   Pi           ~/.pi/agent/sessions          moved by PI_CODING_AGENT_DIR; the sessions alone by
 *                                              PI_CODING_AGENT_SESSION_DIR or `sessionDir` in settings.json
 *   OpenCode     ~/.local/share/opencode/opencode.db, moved by XDG_DATA_HOME or OPENCODE_DB;
 *                a build from another release channel keeps its own opencode-<channel>.db
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { AgentKind } from "../shared/types.ts";
import { expandHome, HOME, record, str } from "./util.ts";

export const isDir = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };
export const isFile = (path: string): boolean => { try { return statSync(path).isFile(); } catch { return false; } };
export const realPath = (path: string): string => { try { return realpathSync(path); } catch { return path; } };
const names = (dir: string): string[] => { try { return readdirSync(dir).sort(); } catch { return []; } };

export interface Harness {
  agent: AgentKind;
  name: string;
  /** the command that starts it */
  command: string;
  /** template for resuming one session: {command}, {id}, {path} and {cwd} are filled in */
  resume: string;
  /** the environment variables that move its state */
  variables: string[];
  /** where its state is when nothing moves it */
  defaultHome(): string;
  /** the folder or file the sessions are in, whether or not it exists */
  store(home: string): string;
  /** the home a variable's value stands for */
  homeFrom(variable: string, value: string): string;
  /** other homes to look at: siblings of the default one, such as ~/.claude-work */
  siblings(): string[];
}

/** a copy someone made before an upgrade is not a profile */
const BACKUP = /(^|[._-])(bak|backup|old|orig|copy)([._-]|\d|$)/i;

const dotSiblings = (prefix: string): string[] => names(HOME)
  .filter((name) => name.startsWith(prefix) && name !== prefix && !BACKUP.test(name.slice(prefix.length))).map((name) => join(HOME, name));

const dataHome = (): string => process.env.XDG_DATA_HOME || join(HOME, ".local", "share");
const configHome = (): string => process.env.XDG_CONFIG_HOME || join(HOME, ".config");

/** The folder Pi keeps its sessions in: its own `sessions`, unless a setting moves it. */
export function piSessions(home: string): string {
  const moved = home === piHome() ? process.env.PI_CODING_AGENT_SESSION_DIR : undefined;
  if (moved) return expandHome(moved);
  try {
    const set = str(record(JSON.parse(readFileSync(join(home, "settings.json"), "utf8"))).sessionDir);
    // a relative one is resolved from each project's folder: there is no one place to read
    if (set !== undefined && isAbsolute(expandHome(set))) return expandHome(set);
  } catch { /* no settings */ }
  return join(home, "sessions");
}
const piHome = (): string => expandHome(process.env.PI_CODING_AGENT_DIR || join(HOME, ".pi", "agent"));

export const HARNESSES: Record<AgentKind, Harness> = {
  claude: {
    agent: "claude", name: "Claude Code", command: "claude", resume: "{command} --resume {id}",
    variables: ["CLAUDE_CONFIG_DIR"],
    defaultHome: () => join(HOME, ".claude"),
    store: (home) => join(home, "projects"),
    homeFrom: (_variable, value) => value,
    siblings: () => [join(configHome(), "claude"), ...dotSiblings(".claude")],
  },
  codex: {
    agent: "codex", name: "Codex", command: "codex", resume: "{command} resume {id}",
    variables: ["CODEX_HOME"],
    defaultHome: () => join(HOME, ".codex"),
    store: (home) => join(home, "sessions"),
    homeFrom: (_variable, value) => value,
    siblings: () => dotSiblings(".codex"),
  },
  pi: {
    agent: "pi", name: "Pi", command: "pi", resume: "{command} --session {path}",
    variables: ["PI_CODING_AGENT_DIR"],
    defaultHome: () => join(HOME, ".pi", "agent"),
    store: piSessions,
    homeFrom: (_variable, value) => value,
    siblings: () => dotSiblings(".pi").flatMap((dir) => [join(dir, "agent"), dir]),
  },
  opencode: {
    agent: "opencode", name: "OpenCode", command: "opencode", resume: "{command} --session {id}",
    variables: ["OPENCODE_DB", "XDG_DATA_HOME"],
    defaultHome: () => join(dataHome(), "opencode", "opencode.db"),
    store: (home) => home,
    homeFrom: (variable, value) => variable === "XDG_DATA_HOME" ? join(value, "opencode", "opencode.db")
      : isAbsolute(value) ? value : join(dataHome(), "opencode", value),
    siblings: () => names(join(dataHome(), "opencode")).filter((name) => /^opencode-[\w.-]+\.db$/.test(name)).map((name) => join(dataHome(), "opencode", name)),
  },
};

export const AGENTS = Object.keys(HARNESSES) as AgentKind[];

/** Whether an agent has kept sessions here. */
export const hasStore = (agent: AgentKind, home: string): boolean =>
  agent === "opencode" ? isFile(home) : isDir(HARNESSES[agent].store(home));

/** A home as someone may give it: `~`, a trailing slash, or the folder just inside or around it. */
export function normalizeHome(agent: AgentKind, path: string): string {
  const given = expandHome(path.trim()).replace(/(?<=.)\/+$/, "");
  if (hasStore(agent, given)) return given;
  const around = dirname(given);
  if (agent === "opencode") {
    return [join(given, "opencode.db"), join(given, "opencode", "opencode.db")].find(isFile) ?? given;
  }
  const inner = agent === "claude" ? "projects" : "sessions";
  if (basename(given) === inner && hasStore(agent, around)) return around;
  const inside = agent === "pi" ? ["agent", ".pi/agent"] : [`.${agent}`];
  return inside.map((name) => join(given, name)).find((home) => hasStore(agent, home)) ?? given;
}

// ---------- the commands someone starts an agent with ----------

export interface Launcher {
  agent: AgentKind;
  home: string;
  /** an alias, a shell function or a script; the agent's own command when a startup file exports the variable */
  command: string;
}

/** One shell word from `at`: quotes and backslashes resolved, up to the first unquoted break. */
export function shellWord(text: string, at = 0): string {
  let out = "";
  let quote = "";
  for (let i = at; i < text.length; i++) {
    const c = text[i]!;
    if (quote === "'") { if (c === "'") quote = ""; else out += c; continue; }
    if (c === "\\" && i + 1 < text.length) {
      const next = text[++i]!;
      out += quote === '"' && !'"$`\\'.includes(next) ? c + next : next;
      continue;
    }
    if (quote === '"') { if (c === '"') quote = ""; else out += c; continue; }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (/[\s;&|)]/.test(c)) break;
    out += c;
  }
  return out;
}

/** A path a shell line spells, or null when it depends on something only that shell knows. */
function shellPath(word: string): string | null {
  const known = (name: string): string | undefined => name === "HOME" ? HOME : process.env[name];
  const path = word
    .replace(/\$\{(\w+):-([^}]*)\}/g, (_, name: string, fallback: string) => known(name) ?? fallback)
    .replace(/\$\{(\w+)\}|\$(\w+)/g, (whole, braced: string | undefined, plain: string | undefined) => known((braced ?? plain)!) ?? whole);
  const expanded = expandHome(path).replace(/(?<=.)\/+$/, "");
  return expanded.includes("$") || expanded.includes("`") || !isAbsolute(expanded) ? null : expanded;
}

const VARIABLE = new RegExp(`(?:^|[\\s;'"(])(${AGENTS.flatMap((agent) => HARNESSES[agent].variables).join("|")})(=|\\s+)`, "g");
const runs = (agent: AgentKind, text: string): boolean => new RegExp(`(^|[\\s/;&|"'])${HARNESSES[agent].command}(?=$|[\\s;&|"'])`, "m").test(text);

/** The homes a piece of shell sets: `VAR=value command`, `export VAR=value`, fish's `set -gx VAR value`. */
function homesIn(text: string): { agent: AgentKind; home: string }[] {
  const found: { agent: AgentKind; home: string }[] = [];
  for (const match of text.matchAll(VARIABLE)) {
    const variable = match[1]!;
    if (match[2] !== "=" && !/\bset\s+(-\w+\s+)*$/.test(text.slice(0, match.index + match[0].indexOf(variable)))) continue;
    const harness = AGENTS.map((agent) => HARNESSES[agent]).find((h) => h.variables.includes(variable))!;
    const word = shellWord(text, match.index + match[0].length);
    const value = variable === "OPENCODE_DB" && /^[\w.-]+$/.test(word) ? word : shellPath(word);
    if (value !== null) found.push({ agent: harness.agent, home: harness.homeFrom(variable, value) });
  }
  return found;
}

/** The aliases, functions and exports of a shell's startup file that give an agent a home. */
export function launchersIn(text: string): Launcher[] {
  const found: Launcher[] = [];
  let fn: string | null = null;
  let body: string[] = [];
  const close = (): void => {
    if (fn !== null) for (const set of homesIn(body.join("\n"))) if (runs(set.agent, body.join("\n"))) found.push({ ...set, command: fn });
    fn = null;
    body = [];
  };
  for (const line of text.replace(/\\\n/g, " ").split("\n")) {
    if (/^\s*#/.test(line)) continue;
    if (fn !== null) {
      if (/^(\}|end\b)/.test(line)) { close(); continue; }
      body.push(line);
      continue;
    }
    const alias = /^\s*alias\s+(?:-\w+\s+)*([\w.:+-]+)(?:=|\s+)(?=\S)/.exec(line);
    if (alias !== null) {
      const command = shellWord(line, alias[0].length);
      for (const set of homesIn(command)) if (runs(set.agent, command)) found.push({ ...set, command: alias[1]! });
      continue;
    }
    const opened = /^\s*(?:function\s+([\w.:+-]+)\s*(?:\(\))?|([\w.:+-]+)\s*\(\))\s*[{;]?(.*)$/.exec(line);
    if (opened !== null) {
      fn = (opened[1] ?? opened[2])!;
      body.push(opened[3]!);
      if (/(\}|;\s*end)\s*$/.test(opened[3]!)) close();
      continue;
    }
    // for every shell: the agent's own command starts there
    if (/^\s*(export|set\s+-\w*x\w*|typeset\s+-\w*x\w*)\s/.test(line)) {
      for (const set of homesIn(line)) if (set.agent !== "opencode") found.push({ ...set, command: HARNESSES[set.agent].command });
    }
  }
  close();
  return found;
}

function startupFiles(): string[] {
  const zsh = process.env.ZDOTDIR || HOME;
  const fish = join(configHome(), "fish");
  const fixed = [
    ...[".zshenv", ".zprofile", ".zshrc", ".zsh_aliases"].map((name) => join(zsh, name)),
    ...[".zshenv", ".zshrc", ".bashrc", ".bash_profile", ".bash_aliases", ".profile", ".aliases", ".functions"].map((name) => join(HOME, name)),
    join(fish, "config.fish"),
  ];
  const folders = [join(configHome(), "zsh"), join(fish, "conf.d"), join(fish, "functions"), join(HOME, ".oh-my-zsh", "custom")];
  return [...new Set([...fixed, ...folders.flatMap((dir) => names(dir).filter((name) => /\.(zsh|sh|bash|fish)$|^\.zsh/.test(name)).map((name) => join(dir, name)))])];
}

/** Small scripts of the person's own: those in a PATH folder inside their home. */
function* scripts(): Generator<{ name: string; text: string }> {
  const dirs = new Set([join(HOME, ".local", "bin"), join(HOME, "bin"), ...(process.env.PATH ?? "").split(":").filter((dir) => dir.startsWith(`${HOME}/`))]);
  for (const dir of dirs) {
    if (dir.includes("/node_modules/")) continue;
    for (const name of names(dir)) {
      const path = join(dir, name);
      try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size > 16 * 1024) continue;
        const text = readFileSync(path, "utf8");
        if (text.startsWith("#!")) yield { name, text: text.replace(/^\s*#.*$/gm, "") };
      } catch { continue; }
    }
  }
}

/** Every way found to start an agent with a home of its own, shell startup files first. */
export function launchers(): Launcher[] {
  const found: Launcher[] = [];
  for (const path of startupFiles()) {
    if (!existsSync(path)) continue;
    try { found.push(...launchersIn(readFileSync(path, "utf8"))); } catch { continue; }
  }
  for (const { name, text } of scripts()) {
    for (const set of homesIn(text)) if (runs(set.agent, text)) found.push({ ...set, command: name });
  }
  const seen = new Set<string>();
  return found.filter((launcher) => {
    const key = `${launcher.agent}\0${launcher.home}\0${launcher.command}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
