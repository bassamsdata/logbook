/** Detection and the settings API, over a made-up home, through the server itself as the page uses it. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ProfileInfo } from "../src/lib/api.ts";
import { makeSampleHome } from "./sampleHome.ts";

const home = realpathSync(mkdtempSync(join(tmpdir(), "logbook-test-")));
const port = 20_000 + (process.pid % 20_000);
const base = `http://127.0.0.1:${port}`;
const config = join(home, ".config/logbook/config.json");
let server: ReturnType<typeof Bun.spawn>;

const post = async (path: string, body: unknown) => (await fetch(`${base}${path}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, unknown>>;
const profiles = async () => (await fetch(`${base}/api/profiles`)).json() as Promise<ProfileInfo[]>;
const profile = async (id: string) => (await profiles()).find((p) => p.id === id);
const until = async (ready: () => Promise<unknown>) => { for (let i = 0; i < 100; i++) { if (await ready().catch(() => false)) return; await Bun.sleep(50); } throw new Error("timed out"); };

beforeAll(async () => {
  makeSampleHome(home);
  // things that must not become profiles of their own
  cpSync(join(home, ".claude"), join(home, ".claude-backup"), { recursive: true });
  mkdirSync(join(home, ".claude-code-router"));
  symlinkSync(join(home, ".codex"), join(home, ".codex-link"));
  // one found with nothing that starts it, and one nothing points at
  cpSync(join(home, ".codex"), join(home, ".codex-spare"), { recursive: true });
  cpSync(join(home, ".claude"), join(home, "clients/acme/.claude"), { recursive: true });
  // Pi with its sessions moved: they are kept straight in that folder
  const moved = join(home, "pi-sessions");
  cpSync(join(home, ".pi/agent/sessions/--code-notes--"), moved, { recursive: true });
  mkdirSync(join(home, ".pi-lab/agent"), { recursive: true });
  writeFileSync(join(home, ".pi-lab/agent/settings.json"), JSON.stringify({ sessionDir: "~/pi-sessions" }));
  server = Bun.spawn([process.execPath, resolve(import.meta.dir, "../server/index.ts")], { env: { HOME: home, PATH: process.env.PATH, LOGBOOK_PORT: String(port) }, stdout: "ignore", stderr: "inherit" });
  await until(async () => (await profiles()).every((p) => p.sessions > 0));
});
afterAll(() => { server.kill(); rmSync(home, { recursive: true, force: true }); });

test("finds each agent's homes, once each, with the command that starts it", async () => {
  expect((await profiles()).map((p) => [p.id, p.command, p.home.replace(home, "~"), p.sessions])).toEqual([
    ["claude", "claude", "~/.claude", 2],
    ["claude-work", "claude-work", "~/.claude-work", 1],
    ["codex", "codex", "~/.codex", 1],
    ["codex-spare", "CODEX_HOME=~/.codex-spare codex", "~/.codex-spare", 1],
    ["codex-lab", "codex-lab", "~/lab/codex", 1],
    ["pi", "pi", "~/.pi/agent", 1],
    ["pi-lab", "PI_CODING_AGENT_DIR=~/.pi-lab/agent pi", "~/.pi-lab/agent", 1],
    ["opencode", "opencode", "~/.local/share/opencode/opencode.db", 1],
  ]);
});

test("says why a folder can't be added", async () => {
  const reason = async (agent: string, path: string) => (await post("/api/profiles/check", { agent, home: path })).reason;
  expect(await reason("claude", "~/nowhere")).toBe("~/nowhere doesn't exist.");
  expect(await reason("codex", "~/code")).toContain("~/code/sessions doesn't exist");
  expect(await reason("claude", "~/.claude-work/projects")).toBe("That is already listed as Claude Code · work.");
  expect(await reason("claude", "clients")).toContain("full path");
  expect((await post("/api/profiles/add", { agent: "claude", home: "~/nowhere" })).error).toBe("~/nowhere doesn't exist.");
  expect((await post("/api/profiles/add", { agent: "vim", home: "~/.claude" })).error).toBe("Choose the agent first.");
});

test("adds a profile from the folder around it, and removes it again", async () => {
  expect(await post("/api/profiles/check", { agent: "claude", home: "~/clients/acme/" })).toEqual({ ok: true, home: join(home, "clients/acme/.claude"), label: "Claude Code · acme", command: "CLAUDE_CONFIG_DIR=~/clients/acme/.claude claude", sessions: 2 });
  expect(await post("/api/profiles/add", { agent: "claude", home: "~/clients/acme", label: "Acme" })).toEqual({ ok: true, id: "claude-acme" });
  await until(async () => (await profile("claude-acme"))?.sessions === 2);
  expect(await profile("claude-acme")).toMatchObject({ label: "Acme", source: "added", command: "CLAUDE_CONFIG_DIR=~/clients/acme/.claude claude" });
  await post("/api/profiles/forget", { id: "claude-acme" });
  expect(await profile("claude-acme")).toBeUndefined();
});

test("keeps a change to a found profile, hides it, and undoes the change", async () => {
  await post("/api/profiles", { id: "codex", label: "Mine", command: "cx" });
  expect(await profile("codex")).toMatchObject({ label: "Mine", command: "cx", source: "changed" });
  await post("/api/profiles", { id: "codex", enabled: false });
  await until(async () => { const p = await profile("codex"); return p?.enabled === false && p.sessions === 0; });
  await post("/api/profiles", { id: "codex", enabled: true });
  await post("/api/profiles/forget", { id: "codex" });
  expect(await profile("codex")).toMatchObject({ label: "Codex", command: "codex", source: "found", enabled: true });
  expect((await post("/api/profiles", { id: "nobody", label: "x" })).error).toBe("No such profile");
});

test("keeps what else is in the config, and never writes over one it can't read", async () => {
  const kept = JSON.parse(readFileSync(config, "utf8"));
  writeFileSync(config, JSON.stringify({ ...kept, mine: "stays" }));
  await post("/api/profiles", { id: "pi", label: "Pie" });
  expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({ mine: "stays", profiles: [{ id: "pi", label: "Pie" }] });
  writeFileSync(config, "{ not json");
  expect((await post("/api/profiles", { id: "pi", label: "Other" })).error).toContain("isn't valid JSON");
  expect(readFileSync(config, "utf8")).toBe("{ not json");
  rmSync(config);
});

test("a profile that appears later is found by a rescan", async () => {
  cpSync(join(home, ".claude"), join(home, ".claude-new"), { recursive: true });
  await post("/api/reindex", {});
  expect(await profile("claude-new")).toMatchObject({ command: "CLAUDE_CONFIG_DIR=~/.claude-new claude" });
});

test("another site's page is refused", async () => {
  const response = await fetch(`${base}/api/profiles/add`, { method: "POST", headers: { "sec-fetch-site": "cross-site" }, body: "{}" });
  expect(response.status).toBe(403);
});
