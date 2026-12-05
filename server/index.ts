/**
 * Logbook's server: reads the agents' session stores (never writes them), keeps the index fresh as
 * they change, and serves the API and the built web app on 127.0.0.1 only.
 */
import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { extname, join, resolve } from "node:path";
import type { ConversationTurn, Profile, SessionDetail, SessionSummary } from "../shared/types.ts";
import { toMarkdown } from "./export.ts";
import { toHtml } from "./exportHtml.ts";
import { Index, keyOf, type StoredSession } from "./indexer.ts";
import { loadConfig, resolveProfiles, resumeCommand, saveConfig } from "./profiles.ts";
import { resumeInRex, rexTargets } from "./rex.ts";
import { SOURCES } from "./sources/index.ts";
import { currentTailnet, fromOwnTailnet, phoneUrl, servingPhone, watchTailnet } from "./tailscale.ts";
import type { ParsedSession } from "./sources/types.ts";
import { HOME, OUTPUT_PREVIEW, record, str } from "./util.ts";

const config = loadConfig();
let profiles: Profile[] = resolveProfiles(config);
const index = new Index();
const port = Number(process.env.LOGBOOK_PORT ?? config.port);
const DIST = resolve(import.meta.dir, "..", "dist");

// ---------- parsed sessions, kept for the few being read ----------

const cache = new Map<string, { version: string; parsed: ParsedSession }>();
const CACHE_SIZE = 6;

function parsedSession(stored: StoredSession): ParsedSession {
  const hit = cache.get(stored.key);
  if (hit !== undefined && hit.version === stored.unit.version) {
    cache.delete(stored.key);
    cache.set(stored.key, hit);
    return hit.parsed;
  }
  const profile = profiles.find((p) => p.id === stored.profile);
  if (profile === undefined) throw new Error(`No profile ${stored.profile}`);
  const parsed = SOURCES[profile.agent].read(profile, stored.unit, (id) => keyOf(profile.id, id));
  cache.set(stored.key, { version: stored.unit.version, parsed });
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return parsed;
}

/** The turns as the page gets them: a long output is cut, and fetched whole by its ref on request. */
function pageTurns(turns: ConversationTurn[]): ConversationTurn[] {
  return turns.map((turn, t) => ({
    ...turn,
    parts: turn.parts.map((part, p) => part.kind === "tool" && part.output.length > OUTPUT_PREVIEW
      ? { ...part, output: `${part.output.slice(0, OUTPUT_PREVIEW)}\n… trimmed`, output_ref: `${t}:${p}`, output_size: part.output.length }
      : part),
  }));
}

function profileOf(key: string): Profile | undefined {
  return profiles.find((profile) => profile.id === key.slice(0, key.indexOf(":")));
}

function resumeLine(session: SessionSummary): string {
  const profile = profileOf(session.key);
  if (profile === undefined) return "";
  return resumeCommand(profile, { id: session.id.split("/")[0]!, path: session.path, cwd: session.cwd });
}

// ---------- live updates ----------

type Listener = (event: string, data: unknown) => void;
const listeners = new Set<Listener>();
const broadcast = (event: string, data: unknown): void => { for (const listener of listeners) listener(event, data); };

let syncTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleSync(delay = 300): void {
  if (syncTimer !== null) clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    syncTimer = null;
    const changed = await index.sync(profiles);
    if (changed.length > 0) broadcast("changed", { keys: changed });
    broadcast("status", index.status);
  }, delay);
}

let watchers: FSWatcher[] = [];
function watchProfiles(): void {
  for (const watcher of watchers) watcher.close();
  watchers = [];
  for (const profile of profiles) {
    if (!profile.enabled) continue;
    for (const root of SOURCES[profile.agent].watchRoots(profile)) {
      if (!existsSync(root)) continue;
      try {
        const isDir = statSync(root).isDirectory();
        watchers.push(watch(root, { recursive: isDir }, () => scheduleSync(profile.agent === "opencode" ? 800 : 300)));
      } catch (error) {
        console.warn(`can't watch ${root}:`, error);
      }
    }
  }
}

// ---------- HTTP ----------

const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
/** a picture opened on its own (an SVG can hold a script) runs nothing on Logbook's origin */
const SANDBOX = { "content-security-policy": "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'", "x-content-type-options": "nosniff" };
const fail = (message: string, status = 400): Response => json({ error: message }, status);

function sessionDetail(key: string): Response {
  const stored = index.get(key);
  if (stored === null) return fail("No such session", 404);
  const parsed = parsedSession(stored);
  const { unit: _unit, ...session } = stored;
  const detail: SessionDetail = {
    session,
    turns: pageTurns(parsed.turns),
    children: index.children(key),
    revision: stored.unit.version,
    resume_command: resumeLine(stored),
  };
  return json(detail);
}

function groupedSearch(query: string, agent: string | null, profile: string | null) {
  const hits = index.search(query).filter((hit) => (agent === null || hit.agent === agent) && (profile === null || hit.profile === profile));
  const groups = new Map<string, { key: string; title: string; agent: string; profile: string; project: string | null; updated_at: string | null; hits: { turn: number; role: string; snippet: string }[] }>();
  for (const hit of hits) {
    let group = groups.get(hit.key);
    if (group === undefined) {
      group = { key: hit.key, title: hit.title, agent: hit.agent, profile: hit.profile, project: hit.project, updated_at: hit.updated_at, hits: [] };
      groups.set(hit.key, group);
    }
    if (group.hits.length < 20) group.hits.push({ turn: hit.turn, role: hit.role, snippet: hit.snippet });
  }
  return [...groups.values()];
}

/**
 * Only this machine's own pages and tools may use the API. A page on another site can still send
 * requests to 127.0.0.1 (a form post needs no permission), and one could rewrite a profile's resume
 * command and then run it; a site whose name points at 127.0.0.1 (DNS rebinding) could read every
 * transcript. So the Host must be a loopback name, or this machine's tailnet name on a request
 * Tailscale Serve brought from the owner's own device (`logbook phone`), and a request the browser
 * marks as coming from another site is refused. Tools such as curl and the CLI send no Sec-Fetch-Site.
 */
function trusted(request: Request): boolean {
  const host = request.headers.get("host") ?? "";
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host) && !fromOwnTailnet(request)) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (origin !== null && request.method !== "GET" && request.method !== "HEAD") {
    try { if (new URL(origin).host !== host) return false; } catch { return false; }
  }
  return true;
}

async function api(request: Request, url: URL): Promise<Response> {
  if (!trusted(request)) return fail("Forbidden", 403);
  const path = url.pathname;
  const param = (name: string): string | null => url.searchParams.get(name);

  if (path === "/api/status") return json({ ...index.status, home: HOME });
  if (path === "/api/phone") {
    const tailnet = currentTailnet();
    if (tailnet === null) return json({ available: false, serving: false, url: null });
    return json({ available: true, serving: await servingPhone(port), url: phoneUrl(tailnet, port) });
  }
  if (path === "/api/profiles" && request.method === "GET") {
    const counts = new Map<string, number>();
    for (const session of index.list()) counts.set(session.profile, (counts.get(session.profile) ?? 0) + 1);
    return json(profiles.map((profile) => ({ ...profile, sessions: counts.get(profile.id) ?? 0 })));
  }
  if (path === "/api/profiles" && request.method === "POST") {
    const body = record(await request.json().catch(() => ({})));
    const id = str(body.id);
    if (id === undefined) return fail("Missing profile id");
    const fresh = loadConfig();
    const entry = fresh.profiles.find((p) => p.id === id) ?? (() => { const created: Record<string, unknown> = { id }; fresh.profiles.push(created); return created; })() as Record<string, unknown>;
    for (const field of ["label", "command", "resume", "home", "agent"] as const) if (typeof body[field] === "string") entry[field] = body[field];
    if (typeof body.enabled === "boolean") fresh.disabled = body.enabled ? fresh.disabled.filter((d) => d !== id) : [...new Set([...fresh.disabled, id])];
    saveConfig(fresh);
    Object.assign(config, fresh);
    profiles = resolveProfiles(config);
    watchProfiles();
    scheduleSync(0);
    return json({ ok: true });
  }
  if (path === "/api/sessions") return json(index.list());
  if (path === "/api/session") {
    const key = param("key");
    return key === null ? fail("Missing key") : sessionDetail(key);
  }
  if (path === "/api/output") {
    const stored = index.get(param("key") ?? "");
    const [t, p] = (param("ref") ?? "").split(":").map(Number);
    if (stored === null || t === undefined || p === undefined) return fail("No such output", 404);
    const part = parsedSession(stored).turns[t]?.parts[p];
    return part?.kind === "tool" ? json({ output: part.output }) : fail("No such output", 404);
  }
  if (path === "/api/image") {
    const stored = index.get(param("key") ?? "");
    const image = stored === null ? undefined : parsedSession(stored).images.get(param("ref") ?? "");
    if (image === undefined) return fail("No such image", 404);
    return new Response(Buffer.from(image.data, "base64"), { headers: { "content-type": image.media_type, "cache-control": "private, max-age=86400", ...SANDBOX } });
  }
  if (path === "/api/file") {
    // a local picture a transcript names (a Codex image, a Markdown image): pictures only
    const file = param("path") ?? "";
    const type = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" }[extname(file).toLowerCase()];
    if (type === undefined || !file.startsWith("/") || !existsSync(file)) return fail("Not found", 404);
    return new Response(Bun.file(file), { headers: { "content-type": type, ...SANDBOX } });
  }
  if (path === "/api/search") {
    const query = (param("q") ?? "").trim();
    return json(query.length === 0 ? [] : groupedSearch(query, param("agent"), param("profile")));
  }
  if (path === "/api/export") {
    const stored = index.get(param("key") ?? "");
    if (stored === null) return fail("No such session", 404);
    const parsed = parsedSession(stored);
    const options = { tools: param("tools") !== "0", thinking: param("thinking") === "1" };
    const base = stored.title.replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || stored.id;
    if (param("format") === "html") {
      return new Response(toHtml(stored, parsed.turns, parsed.images, options), { headers: { "content-type": "text/html; charset=utf-8", "content-disposition": `attachment; filename="${base}.html"`, ...SANDBOX } });
    }
    const markdown = toMarkdown(stored, parsed.turns, options);
    return new Response(markdown, { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${base}.md"` } });
  }
  if (path === "/api/rex") return json(await rexTargets());
  if (path === "/api/resume" && request.method === "POST") {
    const body = record(await request.json().catch(() => ({})));
    const stored = index.get(str(body.key) ?? "");
    if (stored === null) return fail("No such session", 404);
    const command = resumeLine(stored);
    const label = `${stored.agent === "claude" ? "✳" : stored.agent === "codex" ? "◎" : "›"} ${stored.title}`.slice(0, 40);
    const result = await resumeInRex({ target: str(body.target) ?? "new", label, cwd: stored.cwd ?? process.env.HOME ?? "/", command, activate: config.rex.activate_app });
    return json(result, result.ok ? 200 : 502);
  }
  if (path === "/api/reindex" && request.method === "POST") {
    profiles = resolveProfiles(loadConfig());
    watchProfiles();
    scheduleSync(0);
    return json({ ok: true });
  }
  if (path === "/api/events") {
    let send: Listener;
    const stream = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder();
        send = (event, data) => {
          try { controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { listeners.delete(send); }
        };
        listeners.add(send);
        send("status", index.status);
      },
      cancel() { listeners.delete(send); },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" } });
  }
  return fail("Not found", 404);
}

function staticFile(url: URL): Response {
  if (!existsSync(DIST)) return new Response("Logbook's web app is not built yet: run `bun run build`, or use `bun run dev` while developing.", { status: 503 });
  const wanted = resolve(DIST, `.${decodeURIComponent(url.pathname)}`);
  if (wanted.startsWith(DIST) && existsSync(wanted) && statSync(wanted).isFile()) {
    const immutable = wanted.includes(`${DIST}/assets/`);
    return new Response(Bun.file(wanted), { headers: immutable ? { "cache-control": "public, max-age=31536000, immutable" } : {} });
  }
  return new Response(Bun.file(join(DIST, "index.html")));
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    try {
      return url.pathname.startsWith("/api/") ? await api(request, url) : staticFile(url);
    } catch (error) {
      console.error(error);
      return fail(error instanceof Error ? error.message : String(error), 500);
    }
  },
});

console.log(`Logbook on http://127.0.0.1:${server.port}`);
console.log(`Profiles: ${profiles.filter((p) => p.enabled).map((p) => `${p.id} (${p.command})`).join(", ")}`);
watchProfiles();
watchTailnet();
scheduleSync(0);
setInterval(() => scheduleSync(0), 120_000);
// a keepalive comment so proxies and browsers keep the event stream open
setInterval(() => broadcast("ping", Date.now()), 25_000);

