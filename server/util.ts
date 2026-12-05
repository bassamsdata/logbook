import { closeSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { ToolPart } from "../shared/types.ts";

export type Row = Record<string, unknown>;

export const record = (value: unknown): Row =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
export const str = (...values: unknown[]): string | undefined =>
  values.find((value) => typeof value === "string") as string | undefined;
export const nonEmpty = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value : null;

export const HOME = homedir();
export const expandHome = (path: string): string => path === "~" ? HOME : path.startsWith("~/") ? HOME + path.slice(1) : path;
export const tildify = (path: string): string => path === HOME ? "~" : path.startsWith(HOME + "/") ? "~" + path.slice(HOME.length) : path;

export function isoOf(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // seconds or milliseconds
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  return null;
}

/** Above this a tool's output is cut in the page; the whole output is fetched on request. */
export const OUTPUT_PREVIEW = 24_000;

export function trimOutput(part: ToolPart, output: string, ref: string): void {
  if (output.length > OUTPUT_PREVIEW) {
    part.output = output.slice(0, OUTPUT_PREVIEW) + "\n… trimmed";
    part.output_ref = ref;
    part.output_size = output.length;
  } else {
    part.output = output;
    delete part.output_ref;
    delete part.output_size;
  }
}

const label = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const line = value.trim().split("\n")[0]!.trim();
  return line.length > 0 ? line : null;
};

/** The one line a tool row shows after its name (from Ovis transcript-records.ts toolSummary). */
export function toolSummary(name: string, input: Row): string {
  const said = typeof input["command"] === "string" || typeof input["prompt"] === "string" ? label(input["description"]) : null;
  if (said !== null) return said.slice(0, 160);
  const asked = Array.isArray(input["questions"]) ? input["questions"].map((q) => label(record(q)["question"])).filter(Boolean) : [];
  if (asked.length > 0) return asked.join(" · ").slice(0, 160);
  const first = input["command"] ?? input["cmd"] ?? input["file_path"] ?? input["filePath"] ?? input["notebook_path"] ?? input["path"]
    ?? input["pattern"] ?? input["query"] ?? input["description"] ?? input["url"] ?? input["skill"] ?? input["title"];
  if (Array.isArray(first)) return first.map(String).join(" ").slice(0, 160);
  return typeof first === "string" ? (label(first) ?? first).slice(0, 160) : name;
}

/** Strip ANSI/OSC terminal escapes from text an agent recorded from a terminal. */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b[@-Z\\-_]/g, "");
}

/**
 * Every line of a JSONL file, read in chunks so a large transcript is never held twice as a
 * string. `want` sees the raw line first: a line it refuses is never parsed (Claude Code writes
 * request blobs of many megabytes that a viewer never shows).
 */
export function* jsonLines(path: string, want: (line: string) => boolean = () => true): Generator<Row> {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.allocUnsafe(4 * 1024 * 1024);
    let carry: Buffer[] = [];
    let position = 0;
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, position);
      if (read <= 0) break;
      position += read;
      let start = 0;
      for (let at = buffer.indexOf(10, 0); at !== -1 && at < read; at = buffer.indexOf(10, start)) {
        const piece = buffer.subarray(start, at);
        const line = carry.length > 0 ? Buffer.concat([...carry, piece]).toString("utf8") : piece.toString("utf8");
        carry = [];
        start = at + 1;
        const parsed = parseLine(line, want);
        if (parsed !== null) yield parsed;
      }
      if (start < read) carry.push(Buffer.from(buffer.subarray(start, read)));
    }
    if (carry.length > 0) {
      const parsed = parseLine(Buffer.concat(carry).toString("utf8"), want);
      if (parsed !== null) yield parsed;
    }
  } finally {
    closeSync(fd);
  }
}

function parseLine(line: string, want: (line: string) => boolean): Row | null {
  if (line.length < 2 || !want(line)) return null;
  try {
    const value = JSON.parse(line);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : null;
  } catch {
    return null; // a torn tail line while the agent is mid-append
  }
}

export function fileStamp(path: string): { size: number; mtimeMs: number } | null {
  try {
    const stat = statSync(path);
    return stat.isFile() ? { size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) } : null;
  } catch {
    return null;
  }
}

export function projectName(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.replace(/\/+$/, "").split("/");
  // a Claude/Codex worktree names the repository two levels up: repo/.claude/worktrees/name
  const worktree = parts.lastIndexOf("worktrees");
  if (worktree > 1 && (parts[worktree - 1] === ".claude" || parts[worktree - 1] === ".codex")) return parts[worktree - 2] ?? null;
  return parts.at(-1) || cwd;
}

/** A one-line title from a prompt: its first line of words, without Markdown and tags. */
export function titleFrom(text: string): string {
  const line = text.replace(/<[^>]+>/g, " ").split("\n").map((l) => l.replace(/^[#>*\-\s]+/, "").trim()).find((l) => l.length > 0) ?? "";
  return line.length > 100 ? line.slice(0, 99) + "…" : line;
}
