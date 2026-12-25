/**
 * Resuming a session in Rex: a new tab in a Rex session (or a new Rex session) that runs the
 * profile's resume command in the session's folder, through the person's interactive shell so an
 * alias such as `claude-work` resolves. The tab is then brought to the front of the Rex app.
 */
import { existsSync } from "node:fs";
import type { RexTarget } from "../shared/types.ts";
import { personShell } from "./terminals.ts";
import { HOME, record, str } from "./util.ts";

const REX_CANDIDATES = [process.env.REX_BIN, "/Applications/Rex.app/Contents/MacOS/rex", `${HOME}/.local/bin/rex`, "/opt/homebrew/bin/rex", "/usr/local/bin/rex"];

function rexBinary(): string | null {
  const onPath = Bun.which("rex");
  if (onPath !== null) return onPath;
  return REX_CANDIDATES.find((path): path is string => typeof path === "string" && existsSync(path)) ?? null;
}

async function rex(args: string[], timeoutMs = 8000): Promise<{ code: number; stdout: string; stderr: string }> {
  const binary = rexBinary();
  if (binary === null) return { code: 127, stdout: "", stderr: "The rex command was not found." };
  const proc = Bun.spawn([binary, ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, stdout, stderr };
}

export async function rexTargets(): Promise<RexTarget> {
  // a Rex that runs answers in a moment; one that doesn't must not hold up the other places to resume
  const listed = await rex(["ls", "--json"], 1500);
  if (listed.code !== 0) return { available: false, sessions: [], reason: listed.stderr.trim() || "Rex is not running." };
  try {
    const sessions = (record(JSON.parse(listed.stdout)).sessions as unknown[] ?? []).map(record)
      .map((session) => ({ id: str(session.session_id) ?? "", label: str(session.label) ?? "Untitled" })).filter((session) => session.id);
    return { available: true, sessions };
  } catch {
    return { available: false, sessions: [], reason: "Rex answered something unreadable." };
  }
}

/** The Rex app to act on: the one connected app, else none (the tab is still made). */
async function appClient(): Promise<string | null> {
  const clients = await rex(["client", "ls", "--json"]);
  try {
    const apps = (record(JSON.parse(clients.stdout)).clients as unknown[] ?? []).map(record).filter((client) => record(client.info).kind === "app");
    return apps.length === 1 ? str(apps[0]!.client_id) ?? null : null;
  } catch {
    return null;
  }
}

export interface ResumeRequest {
  /** a Rex session id, or "new" for a new Rex session */
  target: string;
  label: string;
  cwd: string;
  command: string;
  activate: boolean;
}

export async function resumeInRex(request: ResumeRequest): Promise<{ ok: boolean; message: string; session_id?: string }> {
  const shell = personShell();
  const cwd = existsSync(request.cwd) ? request.cwd : HOME;
  // the person's interactive shell, so their aliases, functions and PATH are those of a terminal they open themselves
  const program = ["--shell=none", "--json", "--", shell, "-ic", request.command];
  const created = request.target === "new"
    ? await rex(["new", request.label, "-c", cwd, "--window", request.label, ...program])
    : await rex(["window", "new", "-s", request.target, request.label, "-c", cwd, ...program]);
  if (created.code !== 0) return { ok: false, message: created.stderr.trim() || created.stdout.trim() || "Rex refused to open the tab." };
  let sessionId = request.target === "new" ? null : request.target;
  let windowId: string | null = null;
  try {
    const result = record(JSON.parse(created.stdout));
    sessionId = str(result.session_id) ?? sessionId;
    windowId = str(result.window_id) ?? str(record((result.initial_windows as unknown[] | undefined)?.[0]).window_id) ?? null;
  } catch { /* opened, unread */ }
  if (sessionId !== null) {
    const client = await appClient();
    const select = ["do", "session.select", `session_id=${sessionId}`, ...(windowId !== null ? [`window_id=${windowId}`] : [])];
    await rex(client !== null ? ["-C", client, ...select] : select);
  }
  if (request.activate && process.platform === "darwin") {
    Bun.spawn(["open", "-b", "com.superlogical.rex"], { stdout: "ignore", stderr: "ignore" });
  }
  return { ok: true, message: request.target === "new" ? "Opened in a new Rex session." : "Opened in a new Rex tab.", ...(sessionId !== null ? { session_id: sessionId } : {}) };
}
