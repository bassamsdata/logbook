/**
 * Profiles: each agent state directory found on this machine, and the command that resumes its
 * sessions. Found by looking (server/harnesses.ts: the default folders and their siblings, and the
 * aliases, functions, scripts and exports that give an agent another home), then changed and added
 * to by the config file, which Settings writes.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { AgentKind, Profile } from "../shared/types.ts";
import { AGENTS, HARNESSES, hasStore, launchers, normalizeHome, realPath } from "./harnesses.ts";
import { HOME, record, str, tildify } from "./util.ts";

export const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME ?? join(HOME, ".config"), "logbook");
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");
export const CACHE_DIR = join(process.env.XDG_CACHE_HOME ?? join(HOME, ".cache"), "logbook");

/** a profile added by hand, or what was changed of a found one; matched to a found one by id or home */
export type ProfileEntry = Partial<Pick<Profile, "id" | "agent" | "label" | "home" | "command" | "resume">>;

export interface Config {
  port: number;
  profiles: ProfileEntry[];
  /** ids of profiles not to show */
  disabled: string[];
  rex: { activate_app: boolean };
}

const DEFAULT_CONFIG: Config = { port: 7420, profiles: [], disabled: [], rex: { activate_app: true } };
const FIELDS = ["id", "agent", "label", "home", "command", "resume"] as const;

function entryOf(value: unknown): ProfileEntry {
  const row = record(value);
  return Object.fromEntries(FIELDS.flatMap((field) => typeof row[field] === "string" && row[field].trim() ? [[field, row[field]]] : [])) as ProfileEntry;
}

export function loadConfig(): Config {
  try {
    const raw = record(JSON.parse(readFileSync(CONFIG_PATH, "utf8")));
    return {
      port: typeof raw.port === "number" ? raw.port : DEFAULT_CONFIG.port,
      profiles: Array.isArray(raw.profiles) ? raw.profiles.map(entryOf) : [],
      disabled: Array.isArray(raw.disabled) ? raw.disabled.filter((id): id is string => typeof id === "string") : [],
      rex: { activate_app: record(raw.rex).activate_app !== false },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

/** Writes the config, keeping what else is in the file; one that can't be read is left for its owner to fix. */
export function saveConfig(config: Config): void {
  let kept = {};
  if (existsSync(CONFIG_PATH)) {
    try { kept = record(JSON.parse(readFileSync(CONFIG_PATH, "utf8"))); } catch {
      throw new Error(`${tildify(CONFIG_PATH)} isn't valid JSON, so nothing was saved. Fix or remove it first.`);
    }
  }
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify({ ...kept, ...config }, null, 2) + "\n");
}

/** What sets a home apart from the agent's others: `work` of ~/.claude-work or ~/work/.claude. */
function suffixOf(agent: AgentKind, home: string): string {
  const base = (agent === "opencode" ? basename(home, ".db") : agent === "pi" && basename(home) === "agent" ? basename(dirname(home)) : basename(home)).replace(/^\./, "");
  const own = base.replace(new RegExp(`^${agent}[-_.]?`), "");
  if (own.length > 0 || home === HARNESSES[agent].defaultHome()) return own;
  const parent = agent === "opencode" ? dirname(dirname(home)) : dirname(home);
  return parent === HOME ? "" : basename(parent).replace(/^\./, "");
}

function labelOf(agent: AgentKind, home: string, command: string): string {
  const { name, command: usual } = HARNESSES[agent];
  const suffix = suffixOf(agent, home);
  // a command that sets the home itself says nothing the folder doesn't
  const own = command.includes(" ") || command === usual ? null : command;
  if (suffix.length === 0) return own !== null ? `${name} · ${own}` : name;
  return own !== null && own !== suffix && own !== `${usual}-${suffix}` ? `${name} · ${suffix} (${own})` : `${name} · ${suffix}`;
}

/** A POSIX shell word. */
export const shellQuote = (word: string): string => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`;

/** The agent's own command, told which home to use: what starts a home that no alias or script of theirs does. */
const commandAt = (agent: AgentKind, home: string): string =>
  `${HARNESSES[agent].variables[0]}=${shellQuote(home) === home ? tildify(home) : shellQuote(home)} ${HARNESSES[agent].command}`;

function uniqueId(wanted: string, taken: readonly Profile[]): string {
  const base = wanted.toLowerCase().replace(/[^\w.-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "") || "profile";
  let id = base;
  for (let n = 2; taken.some((profile) => profile.id === id); n++) id = `${base}-${n}`;
  return id;
}

export function detectProfiles(): Profile[] {
  const found = launchers();
  const profiles: Profile[] = [];
  for (const agent of AGENTS) {
    const harness = HARNESSES[agent];
    const own = found.filter((launcher) => launcher.agent === agent);
    // where the plain command starts: a startup file may export another home for every shell
    const usual = own.find((launcher) => launcher.command === harness.command)?.home ?? harness.defaultHome();
    const environment = harness.variables.flatMap((variable) => process.env[variable] ? [harness.homeFrom(variable, process.env[variable]!)] : []);
    const stores = new Set<string>();
    for (const given of [harness.defaultHome(), ...harness.siblings(), ...own.map((launcher) => launcher.home), ...environment]) {
      const home = normalizeHome(agent, given);
      if (!hasStore(agent, home)) continue;
      // two homes that share their sessions (a linked folder) are one profile
      const store = realPath(harness.store(home));
      if (stores.has(store)) continue;
      stores.add(store);
      const plain = home === usual ? harness.command : commandAt(agent, home);
      const commands = [...new Set([...own.filter((launcher) => launcher.home === home).map((launcher) => launcher.command), plain])];
      const suffix = suffixOf(agent, home);
      profiles.push({
        id: uniqueId(suffix.length > 0 ? `${agent}-${suffix}` : agent, profiles), agent, home, commands, command: commands[0]!,
        label: labelOf(agent, home, commands[0]!), resume: harness.resume, source: "found", enabled: true,
      });
    }
  }
  return profiles;
}

/** The found profiles with the config's changes and additions applied. */
export function resolveProfiles(config: Config): Profile[] {
  const profiles = detectProfiles();
  for (const entry of config.profiles) {
    const existing = profiles.find((profile) => profile.id === entry.id || (entry.home !== undefined && profile.home === normalizeHome(profile.agent, entry.home)));
    if (existing !== undefined) {
      const home = entry.home === undefined ? existing.home : normalizeHome(existing.agent, entry.home);
      Object.assign(existing, entry, { home, agent: existing.agent, source: "changed" });
    } else if (entry.home !== undefined && AGENTS.includes(entry.agent as AgentKind)) {
      const agent = entry.agent as AgentKind;
      const home = normalizeHome(agent, entry.home);
      const command = entry.command ?? HARNESSES[agent].command;
      profiles.push({
        id: entry.id ?? uniqueId(`${agent}-${suffixOf(agent, home)}`, profiles), agent, home, command, commands: [command],
        label: entry.label ?? labelOf(agent, home, command), resume: entry.resume ?? HARNESSES[agent].resume, source: "added", enabled: true,
      });
    }
  }
  for (const profile of profiles) profile.enabled = !config.disabled.includes(profile.id);
  return profiles;
}

// ---------- what Settings changes ----------

/** Keeps a change to a profile. The entry names the profile's home too, so it holds if its id changes. */
export function changeProfile(config: Config, profile: Profile, change: ProfileEntry & { enabled?: boolean }): void {
  const fields = entryOf(change);
  delete fields.id;
  delete fields.agent;
  if (Object.keys(fields).length > 0) {
    let entry = config.profiles.find((p) => p.id === profile.id);
    if (entry === undefined) { entry = { id: profile.id, home: tildify(profile.home) }; config.profiles.push(entry); }
    Object.assign(entry, fields);
  }
  if (change.enabled !== undefined) {
    config.disabled = config.disabled.filter((id) => id !== profile.id);
    if (!change.enabled) config.disabled.push(profile.id);
  }
}

/** Forgets what the config says of a profile: an added one goes away, a changed one is as it was found. */
export function forgetProfile(config: Config, profile: Profile): void {
  config.profiles = config.profiles.filter((entry) => entry.id !== profile.id && (entry.home === undefined || normalizeHome(profile.agent, entry.home) !== profile.home));
  if (profile.source === "added") config.disabled = config.disabled.filter((id) => id !== profile.id);
}

export type HomeCheck = { ok: true; home: string; label: string; command: string } | { ok: false; reason: string };

/** Whether a folder someone gives is a home of this agent that isn't listed yet. */
export function checkHome(agent: AgentKind, given: string, profiles: readonly Profile[]): HomeCheck {
  const { name, store } = HARNESSES[agent];
  if (given.trim().length === 0) return { ok: false, reason: "Give the folder." };
  const home = normalizeHome(agent, given);
  if (!home.startsWith("/")) return { ok: false, reason: "Give a full path, or one that starts with ~/." };
  if (!existsSync(home)) return { ok: false, reason: `${tildify(home)} doesn't exist.` };
  if (!hasStore(agent, home)) return { ok: false, reason: agent === "opencode" ? `There is no OpenCode database in ${tildify(home)}.` : `${name} has kept no sessions there: ${tildify(store(home))} doesn't exist.` };
  const listed = profiles.find((profile) => profile.agent === agent && realPath(store(profile.home)) === realPath(store(home)));
  if (listed !== undefined) return { ok: false, reason: `That is already listed as ${listed.label}.` };
  const started = launchers().find((launcher) => launcher.agent === agent && launcher.home === home)?.command ?? commandAt(agent, home);
  return { ok: true, home, command: started, label: labelOf(agent, home, started) };
}

/** Adds a profile to the config; the caller has checked its home. */
export function addProfile(config: Config, entry: ProfileEntry & { agent: AgentKind; home: string }, profiles: readonly Profile[]): string {
  const suffix = suffixOf(entry.agent, entry.home);
  const id = uniqueId(entry.id ?? (suffix.length > 0 ? `${entry.agent}-${suffix}` : entry.agent), profiles);
  config.profiles.push({ ...entryOf(entry), id, home: tildify(entry.home) });
  return id;
}

export function resumeCommand(profile: Profile, session: { id: string; path: string; cwd: string | null }): string {
  return profile.resume
    .replaceAll("{command}", profile.command)
    .replaceAll("{id}", shellQuote(session.id))
    .replaceAll("{path}", shellQuote(session.path))
    .replaceAll("{cwd}", shellQuote(session.cwd ?? HOME));
}
