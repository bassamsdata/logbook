/**
 * Builds the single file for this computer and uses it as a person would, in a temporary home with
 * invented sessions: it has to start, find every profile, open every session, search, and stop.
 *
 *   bun run smoke
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import type { SessionDetail } from "../shared/types.ts";
import { makeSampleHome } from "../test/sampleHome.ts";
import { BUILD, compile, prepare, tidy } from "./compile.ts";

const PROFILES = ["claude", "claude-work", "codex", "codex-lab", "opencode", "pi"];
const SESSIONS = 7;
const started = Date.now();

function check(what: string, ok: boolean, found: unknown): void {
  if (!ok) throw new Error(`${what}: ${typeof found === "string" ? found : JSON.stringify(found)}`);
  console.log(`✓ ${what}`);
}

const file = join(BUILD, "logbook");
await compile(await prepare(), file);
tidy();

const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const port = String(free.port);
await free.stop(true);
const base = `http://127.0.0.1:${port}`;
const home = mkdtempSync(join(tmpdir(), "logbook-smoke-"));
makeSampleHome(home);

/** Only the system's own folders on PATH: the file mustn't lean on Bun or anything else installed. */
async function logbook(...args: string[]): Promise<string> {
  const proc = Bun.spawn([file, ...args], { cwd: home, env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LOGBOOK_PORT: port }, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`logbook ${args.join(" ")} ended with ${code}:\n${out}${err}`);
  return out.trim();
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(base + path, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`${path} answered ${response.status}: ${await response.text()}`);
  return await response.json() as T;
}

try {
  const version = await logbook("--version");
  check(`is version ${pkg.version}`, version === pkg.version, version);
  const url = await logbook("url");
  check("starts in the background", url === `${base}/`, url);

  let status = { indexing: true, sessions: 0, last_indexed_at: null as string | null };
  for (const until = Date.now() + 20_000; Date.now() < until && (status.indexing || status.last_indexed_at === null); await Bun.sleep(100)) status = await api("/api/status");
  check(`finds the ${SESSIONS} sessions`, status.sessions === SESSIONS, status);
  const profiles = (await api<{ id: string }[]>("/api/profiles")).map((profile) => profile.id).sort();
  check(`finds the ${PROFILES.length} profiles`, profiles.join() === PROFILES.join(), profiles);

  const sessions = await api<{ key: string }[]>("/api/sessions");
  const empty = (await Promise.all(sessions.map(async ({ key }) => ({ key, turns: (await api<SessionDetail>(`/api/session?key=${encodeURIComponent(key)}`)).turns.length })))).filter(({ turns }) => turns < 2);
  check("opens every session", empty.length === 0, empty);
  const hits = await api<unknown[]>("/api/search?q=discount");
  check("searches their text", hits.length > 0, hits);

  const page = await (await fetch(base)).text();
  const assets = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]!);
  const missing = (await Promise.all(assets.map(async (path) => {
    const response = await fetch(base + path);
    return { path, type: response.headers.get("content-type") ?? "", size: (await response.arrayBuffer()).byteLength };
  }))).filter(({ type, size }) => type.startsWith("text/html") || size === 0);
  check("serves the page and what it loads", assets.length >= 2 && missing.length === 0, assets.length >= 2 ? missing : page);

  await logbook("stop");
  check("stops", await fetch(base).then(() => false, () => true), "it still answers");
  console.log(`Logbook ${pkg.version} works on ${process.platform}-${process.arch} (${((Date.now() - started) / 1000).toFixed(1)} s).`);
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  const log = Bun.file(join(home, ".cache", "logbook", "server.log"));
  if (await log.exists()) console.error(`\nThe server's log:\n${await log.text()}`);
  await logbook("stop").catch(() => {});
  process.exitCode = 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
