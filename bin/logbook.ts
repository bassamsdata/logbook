/**
 * The logbook command: starts the server in the background when it isn't running, and opens the
 * page (through `rex open` inside a Rex terminal, so it reaches the computer the person is at).
 *
 *   logbook                     open Logbook
 *   logbook <session id>        open that session (a full id, a key, or the first 6+ characters)
 *   logbook <words…>            open Logbook searching for the words
 *   logbook phone [off]         open it on your phone, through Tailscale
 *   logbook status | stop | reindex | serve | url | version
 *
 * It runs from a checkout (bin/logbook, with Bun) or as the single-file build (scripts/compile.ts),
 * which holds the web app and Bun itself; either way the server is this same program's `serve`.
 */
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderUnicodeCompact } from "uqr";
import pkg from "../package.json";
import { CACHE_DIR, loadConfig } from "../server/profiles.ts";
import { phoneUrl, readTailnet, servingPhone, startServe, stopServe, tailscaleBinary } from "../server/tailscale.ts";
import { HOME } from "../server/util.ts";
import { isCompiled, ROOT } from "../server/web.ts";

const PORT = Number(process.env.LOGBOOK_PORT ?? loadConfig().port);
const BASE = `http://127.0.0.1:${PORT}`;
const PID_FILE = join(CACHE_DIR, "server.pid");
const LOG_FILE = join(CACHE_DIR, "server.log");

const HELP = `Logbook: read your Claude Code, Codex, Pi and OpenCode sessions as chats.

Usage:
  logbook                   open Logbook (starts the server if it isn't running)
  logbook <session id>      open a session: a full id, a profile:id key, or its first 6+ characters
  logbook <words…>          open Logbook searching for the words
  logbook status            whether the server runs, and what it has indexed
  logbook stop              stop the background server
  logbook reindex           read the profiles again and update the index
  logbook serve             run the server in this terminal (Ctrl-C stops it)
  logbook phone             reach Logbook from your phone: shares it on your own tailnet
                            (Tailscale Serve, HTTPS, your devices only) and shows a QR code
  logbook phone off         stop sharing it on the tailnet
  logbook url [<id|words>]  print the page's address instead of opening it
  logbook version           this version

Options:
  -p, --print               print the address instead of opening it
  -h, --help                this help

The server listens on ${BASE} only (LOGBOOK_PORT or "port" in ~/.config/logbook/config.json).
Its log is ${LOG_FILE.replace(process.env.HOME ?? "", "~")}.`;

async function get<T>(path: string, timeoutMs = 1500): Promise<T | null> {
  try {
    const response = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok ? await response.json() as T : null;
  } catch {
    return null;
  }
}

interface Status { indexing: boolean; done: number; total: number; sessions: number; last_indexed_at: string | null; version?: string }
const status = () => get<Status>("/api/status");

function newest(path: string): number {
  if (!existsSync(path)) return 0;
  const stat = statSync(path);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let latest = stat.mtimeMs;
  for (const name of readdirSync(path)) latest = Math.max(latest, newest(join(path, name)));
  return latest;
}

/** Builds the web app when it is missing or older than its sources (a git pull, an edit). */
function buildIfStale(): void {
  if (isCompiled()) return;
  const built = join(ROOT, "dist", "index.html");
  const sources = Math.max(newest(join(ROOT, "src")), newest(join(ROOT, "shared")), newest(join(ROOT, "index.html")), newest(join(ROOT, "public")));
  if (existsSync(built) && statSync(built).mtimeMs >= sources) return;
  console.error(existsSync(built) ? "Rebuilding the web app…" : "Building the web app…");
  const result = spawnSync("bun", ["run", "build"], { cwd: ROOT, stdio: ["ignore", "ignore", "inherit"] });
  if (result.status !== 0) { console.error("The build failed: see above."); process.exit(1); }
}

/** Starts the server in the background unless one answers already; resolves once it answers. */
async function ensureServer(): Promise<void> {
  const running = await status();
  if (running !== null && (running.version === pkg.version || !await stopServer())) return;
  buildIfStale();
  mkdirSync(CACHE_DIR, { recursive: true });
  const log = openSync(LOG_FILE, "a");
  const child = spawn(process.execPath, [...(isCompiled() ? [] : [join(ROOT, "bin", "logbook.ts")]), "serve"], { cwd: HOME, detached: true, stdio: ["ignore", log, log], env: { ...process.env, LOGBOOK_PORT: String(PORT) } });
  closeSync(log);
  child.unref();
  if (child.pid !== undefined) writeFileSync(PID_FILE, `${child.pid}\n`);
  for (let waited = 0; waited < 15_000; waited += 150) {
    if (await status() !== null) return;
    if (child.exitCode !== null) break;
    await Bun.sleep(150);
  }
  console.error(`The server didn't start. Its log, ${LOG_FILE}, ends with:\n`);
  console.error(readFileSync(LOG_FILE, "utf8").split("\n").slice(-15).join("\n"));
  process.exit(1);
}

function insideRex(): boolean {
  return process.env.TERM_PROGRAM === "rex" || process.env.REX_BLOCK !== undefined;
}

/** Opens the page: through Rex inside a Rex terminal, else (or when Rex refuses) the system's way. */
function openUrl(url: string): void {
  const run = (command: string[]): boolean => spawnSync(command[0]!, command.slice(1), { stdio: ["ignore", "ignore", "pipe"] }).status === 0;
  if (insideRex() && Bun.which("rex") !== null && run(["rex", "open", url])) return;
  const system = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  if (!run(system)) console.log(url);
}

interface Summary { key: string; id: string; title: string; profile: string; updated_at: string | null }

/** The address for an argument: a session it names, else a search for it. */
async function addressFor(words: string[]): Promise<string> {
  if (words.length === 0) return `${BASE}/`;
  const text = words.join(" ").trim();
  if (words.length === 1 && /^[\w.:-]{6,}$/.test(text)) {
    const sessions = await get<Summary[]>("/api/sessions", 10_000) ?? [];
    const wanted = text.toLowerCase();
    const exact = sessions.filter((s) => s.key.toLowerCase() === wanted || s.id.toLowerCase() === wanted);
    const matches = exact.length > 0 ? exact : sessions.filter((s) => s.id.toLowerCase().startsWith(wanted) || s.key.toLowerCase().startsWith(wanted));
    if (matches.length === 1) return `${BASE}/#/s/${encodeURIComponent(matches[0]!.key)}`;
    if (matches.length > 1) {
      console.error(`${matches.length} sessions start with ${text}:`);
      for (const s of matches.slice(0, 10)) console.error(`  ${s.key}  ${s.title}`);
      process.exit(1);
    }
  }
  return `${BASE}/?q=${encodeURIComponent(text)}`;
}

function serverPid(): number | null {
  try {
    const pid = Number(readFileSync(PID_FILE, "utf8").trim());
    if (Number.isInteger(pid) && pid > 0) { process.kill(pid, 0); return pid; }
  } catch { /* none, or gone */ }
  // started some other way (`bun run server`): the process listening on the port, if it is Logbook's
  const found = spawnSync("lsof", ["-nP", "-t", `-iTCP:${PORT}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout?.trim().split("\n")[0];
  const pid = Number(found);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const command = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "";
  return /server\/index\.ts|logbook(\.ts)? serve\b/.test(command) ? pid : null;
}

/** Stops the server this command started (an older version, after an upgrade); false when it isn't one. */
async function stopServer(): Promise<boolean> {
  const pid = serverPid();
  if (pid === null) return false;
  process.kill(pid, "SIGTERM");
  rmSync(PID_FILE, { force: true });
  for (let waited = 0; waited < 5000 && await status() !== null; waited += 100) await Bun.sleep(100);
  return true;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("-h") || args.includes("--help") || args[0] === "help") { console.log(HELP); return; }
  if (args[0] === "-v" || args[0] === "--version") { console.log(pkg.version); return; }
  const print = args.includes("-p") || args.includes("--print");
  const rest = args.filter((a) => a !== "-p" && a !== "--print");
  const [command, ...more] = rest;

  switch (command) {
    case "serve": {
      if (await status() !== null) { console.error(`Logbook already runs at ${BASE}. Stop it first: logbook stop`); process.exit(1); }
      buildIfStale();
      process.env.LOGBOOK_PORT = String(PORT);
      await import("../server/index.ts");
      return;
    }
    case "version": { console.log(pkg.version); return; }
    case "status": {
      const now = await status();
      if (now === null) { console.log(`Not running (${BASE}).`); process.exitCode = 1; return; }
      const pid = serverPid();
      console.log(`Logbook ${now.version ?? ""} running at ${BASE}${pid !== null ? ` (pid ${pid})` : ""}.`);
      console.log(now.indexing ? `Indexing: ${now.done} of ${now.total} changed sessions read.` : `${now.sessions} sessions indexed${now.last_indexed_at ? `, last at ${new Date(now.last_indexed_at).toLocaleTimeString()}` : ""}.`);
      const phone = await get<{ available: boolean; serving: boolean; url: string | null }>("/api/phone", 5000);
      if (phone?.serving) console.log(`On your phone: ${phone.url} (your tailnet only).`);
      const profiles = await get<{ id: string; enabled: boolean; sessions: number }[]>("/api/profiles") ?? [];
      if (profiles.length > 0) console.log(`Profiles: ${profiles.filter((p) => p.enabled).map((p) => `${p.id} ${p.sessions}`).join(", ")}`);
      return;
    }
    case "stop": {
      const pid = serverPid();
      if (pid === null) { console.log(await status() === null ? "Not running." : `Something answers at ${BASE}, but it isn't a server this command started.`); return; }
      await stopServer();
      console.log(`Stopped (pid ${pid}).`);
      return;
    }
    case "phone": {
      if (tailscaleBinary() === null) { console.error("Tailscale isn't installed. Install it on this computer and your phone, sign both in to the same account, and try again."); process.exit(1); }
      const tailnet = await readTailnet();
      if (tailnet === null) { console.error("Tailscale isn't running or signed in on this computer."); process.exit(1); }
      if (more[0] === "off") {
        const stopped = await stopServe(PORT);
        console.log(stopped.ok ? "Logbook is no longer shared on your tailnet." : `Tailscale refused: ${stopped.message}`);
        return;
      }
      await ensureServer();
      if (!await servingPhone(PORT)) {
        const started = await startServe(PORT);
        if (!started.ok) { console.error(`Tailscale refused: ${started.message}`); process.exit(1); }
      }
      const url = phoneUrl(tailnet, PORT);
      console.log(`\n${renderUnicodeCompact(url, { border: 2 })}\n`);
      console.log(`Open ${url} on your phone (scan the code), with Tailscale on and signed in as ${tailnet.owner ?? "you"}.`);
      console.log("Only your own devices on this tailnet can open it. To stop sharing: logbook phone off");
      console.log("On the phone, Add to Home screen (Android) or Share → Add to Home Screen (iPhone) makes it an app.");
      return;
    }
    case "reindex": {
      await ensureServer();
      const response = await fetch(`${BASE}/api/reindex`, { method: "POST" });
      console.log(response.ok ? "Reindexing: `logbook status` shows the progress." : `The server refused: ${response.status}`);
      return;
    }
    case "url": {
      await ensureServer();
      console.log(await addressFor(more));
      return;
    }
    default: {
      await ensureServer();
      const url = await addressFor(rest);
      if (print) console.log(url); else openUrl(url);
    }
  }
}

await main();
