/**
 * Pi sessions: `<agent dir>/sessions/<cwd>/<time>_<id>.jsonl` (straight in the folder when a setting
 * moves it), a tree of entries (`id`/`parentId`) whose last leaf is the branch the session is on. Record handling follows Ovis's pi-family reader
 * (server/transcript-records.ts, MIT, © devswha).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { ConversationPart, ConversationTurn, ToolPart } from "../../shared/types.ts";
import { piSessions } from "../harnesses.ts";
import { fileStamp, isoOf, jsonLines, nonEmpty, record, str, stripAnsi, titleFrom, toolSummary, type Row } from "../util.ts";
import { emptyMeta, type ParsedSession, type SessionUnit, type Source } from "./types.ts";

const FILE = /^(?:[\dTZ:.-]+_)?([0-9a-f-]{8,})\.jsonl$/i;

export const piSource: Source = {
  agent: "pi",
  watchRoots: (profile) => [piSessions(profile.home)],
  list(profile) {
    const root = piSessions(profile.home);
    const units: SessionUnit[] = [];
    const add = (dir: string, name: string): void => {
      const match = FILE.exec(name);
      if (match === null) return;
      const path = join(dir, name);
      const stamp = fileStamp(path);
      if (stamp === null || stamp.size === 0) return;
      units.push({ id: match[1]!, path, version: `${stamp.mtimeMs}:${stamp.size}`, size: stamp.size });
    };
    let entries: string[];
    try { entries = readdirSync(root); } catch { return units; }
    for (const entry of entries) {
      if (entry.endsWith(".jsonl")) { add(root, entry); continue; }
      let names: string[];
      try { names = readdirSync(join(root, entry)); } catch { continue; }
      for (const name of names) add(join(root, entry), name);
    }
    return units;
  },
  read(_profile, unit) {
    return parsePi(unit.path);
  },
};

/** The entries on the branch the session ended on. */
function activeBranch(entries: Row[]): Row[] {
  const byId = new Map<string, Row>();
  for (const entry of entries) if (typeof entry.id === "string" && entry.type !== "session") byId.set(entry.id, entry);
  const leaf = entries.findLast((entry) => typeof entry.id === "string" && entry.type !== "session");
  if (leaf === undefined || !entries.some((entry) => "parentId" in entry)) return entries;
  const onPath = new Set<string>();
  for (let at: Row | undefined = leaf; at !== undefined;) {
    const id = at.id as string;
    if (onPath.has(id)) break;
    onPath.add(id);
    const parent = str(at.parentId);
    at = parent === undefined ? undefined : byId.get(parent);
  }
  return entries.filter((entry) => typeof entry.id !== "string" || entry.type === "session" || onPath.has(entry.id));
}

const blocks = (content: unknown): Row[] => typeof content === "string" ? [{ type: "text", text: content }] : Array.isArray(content) ? content.map(record) : [];
const textOf = (content: unknown): string => blocks(content).filter((b) => b.type === "text").map((b) => str(b.text) ?? "").join("\n");

export function parsePi(path: string): ParsedSession {
  const meta = emptyMeta();
  const images: ParsedSession["images"] = new Map();
  const entries = [...jsonLines(path)];
  let name: string | null = null;
  const turns: ConversationTurn[] = [];
  const calls = new Map<string, ToolPart>();
  const assistant = (ts: string | null): ConversationTurn => {
    let turn = turns.at(-1);
    if (turn?.role !== "assistant") { turn = { role: "assistant", ts, parts: [] }; turns.push(turn); }
    if (ts !== null) turn.end_ts = ts;
    return turn;
  };
  const picture = (block: Row, ref: string): { media_type: string; ref: string } | null => {
    const data = str(block.data);
    if (block.type !== "image" || data === undefined) return null;
    const media_type = str(block.mimeType, block.mediaType) ?? "image/png";
    images.set(ref, { media_type, data });
    return { media_type, ref };
  };

  for (const entry of activeBranch(entries)) {
    const ts = isoOf(entry.timestamp);
    if (ts !== null) { meta.started_at ??= ts; meta.updated_at = ts; }
    if (entry.type === "session") { meta.cwd ??= str(entry.cwd) ?? null; continue; }
    if (entry.type === "session_info") { name = nonEmpty(entry.name); continue; }
    if (entry.type === "model_change") { meta.model = str(entry.modelId) ?? meta.model; continue; }
    if (entry.type === "compaction") {
      turns.push({ role: "user", ts, parts: [{ kind: "compact", text: str(entry.summary) ?? "" }] });
      continue;
    }
    if (entry.type === "branch_summary") {
      turns.push({ role: "user", ts, parts: [{ kind: "notice", text: str(entry.summary) ?? "", source: "branch-summary" }] });
      continue;
    }
    if (entry.type === "custom_message") {
      if (entry.display !== false && typeof entry.content === "string" && entry.content.trim()) {
        turns.push({ role: "user", ts, parts: [{ kind: "notice", text: entry.content, source: str(entry.customType) ?? "custom" }] });
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const message = record(entry.message);
    if (message.display === false) continue;
    const role = message.role;
    if (role === "user") {
      const parts: ConversationPart[] = [];
      blocks(message.content).forEach((block, index) => {
        const image = picture(block, `${entry.id}:${index}`);
        if (image !== null) parts.push({ kind: "image", ...image });
      });
      const text = textOf(message.content);
      if (text.trim()) parts.push({ kind: "text", text });
      if (parts.length > 0) turns.push({ role: "user", ts, parts });
    } else if (role === "assistant") {
      meta.model = str(message.model) ?? meta.model;
      const turn = assistant(ts);
      for (const block of blocks(message.content)) {
        if (block.type === "text" && nonEmpty(block.text)) turn.parts.push({ kind: "text", text: block.text as string });
        else if (block.type === "thinking" && nonEmpty(block.thinking)) turn.parts.push({ kind: "thinking", text: (block.thinking as string).trim() });
        else if (block.type === "toolCall") {
          const name = str(block.name, block.toolName) ?? "tool";
          const input = record(block.arguments ?? block.input ?? block.toolInput);
          const part: ToolPart = { kind: "tool", name, summary: toolSummary(name, input), input: JSON.stringify(input, null, 2), output: "", state: "pending" };
          const id = str(block.id, block.toolCallId, block.callId);
          if (id !== undefined) { part.call_id = id; calls.set(id, part); }
          turn.parts.push(part);
        }
      }
      if (message.stopReason === "error" && nonEmpty(message.errorMessage)) turn.parts.push({ kind: "text", text: `Error: ${message.errorMessage as string}`, failed: true });
      if (message.stopReason === "aborted") turns.push({ role: "user", ts, parts: [{ kind: "notice", text: "Stopped", source: "stopped" }] });
    } else if (role === "toolResult") {
      const tool = calls.get(str(message.toolCallId, message.callId) ?? "");
      if (tool === undefined) continue;
      tool.output = stripAnsi(textOf(message.content));
      tool.state = message.isError === true ? "error" : "ok";
      if (message.isError === true) tool.error = true;
      const shown = blocks(message.content).flatMap((block, index) => picture(block, `${entry.id}:${index}`) ?? []);
      if (shown.length > 0) tool.images = shown;
    } else if (role === "bashExecution") {
      turns.push({ role: "user", ts, parts: [{ kind: "shell", command: str(message.command) ?? "", stdout: stripAnsi(str(message.output) ?? "") }] });
    }
  }

  const firstText = turns.find((turn) => turn.role === "user")?.parts.find((part) => part.kind === "text");
  meta.first_prompt = firstText?.kind === "text" ? firstText.text.slice(0, 2000) : "";
  meta.title = name ?? (meta.first_prompt ? titleFrom(meta.first_prompt) : null);
  return { meta, turns: turns.filter((turn) => turn.parts.length > 0), images };
}
