/**
 * OpenCode keeps every session in one SQLite store (`<data>/opencode/opencode.db`): 2.x writes
 * `session_v2` / `session_message` (+ `session_part`), 1.x wrote `session` / `message` / `part`,
 * and a migrated store holds both. Read-only, never written. The record mapping is Ovis's
 * (server/opencode.ts, MIT, © devswha), with the 1.x rows adapted to the 2.x shape as it does.
 */
import { Database } from "bun:sqlite";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { ConversationPart, ConversationTurn, ToolPart } from "../../shared/types.ts";
import { isoOf, nonEmpty, record, str, stripAnsi, titleFrom, toolSummary, type Row } from "../util.ts";
import { emptyMeta, type ParsedSession, type SessionUnit, type Source } from "./types.ts";

function open(path: string): Database | null {
  if (!existsSync(path)) return null;
  try {
    const db = new Database(path, { readonly: true, create: false });
    db.exec("PRAGMA busy_timeout = 2000");
    return db;
  } catch {
    // a WAL store with no side files may refuse a plain read-only open on macOS: every row is in the file then
    try { return new Database(`file:${path}?immutable=1`, { readonly: true }); } catch { return null; }
  }
}

const hasTable = (db: Database, name: string): boolean =>
  db.query<{ n: string }, [string]>("SELECT name AS n FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== null;

const parse = (data: string): Row => { try { return record(JSON.parse(data)); } catch { return {}; } };

export const opencodeSource: Source = {
  agent: "opencode",
  watchRoots: (profile) => [dirname(profile.home)],
  list(profile) {
    const db = open(profile.home);
    if (db === null) return [];
    try {
      const size = statSync(profile.home).size;
      const units: SessionUnit[] = [];
      const seen = new Set<string>();
      if (hasTable(db, "session_v2")) {
        const stats = new Map(db.query<{ id: string; n: number; t: number }, []>(
          "SELECT session_id AS id, count(*) AS n, max(time_updated) AS t FROM session_message GROUP BY session_id").all().map((row) => [row.id, row]));
        for (const row of db.query<{ id: string; parent_id: string | null; title: string | null; directory: string; time_updated: number }, []>(
          "SELECT id, parent_id, title, directory, time_updated FROM session_v2").all()) {
          const stat = stats.get(row.id);
          if (stat === undefined) continue;
          seen.add(row.id);
          units.push({ id: row.id, path: profile.home, version: `v2:${row.time_updated}:${stat.n}:${stat.t}`, size: Math.round(size / 1000), ...(row.parent_id ? { parentId: row.parent_id } : {}), hint: { flavor: "v2", title: row.title, directory: row.directory } });
        }
      }
      if (hasTable(db, "session") && hasTable(db, "message")) {
        const stats = new Map(db.query<{ id: string; n: number; t: number }, []>(
          "SELECT session_id AS id, count(*) AS n, max(time_updated) AS t FROM message GROUP BY session_id").all().map((row) => [row.id, row]));
        for (const row of db.query<{ id: string; parent_id: string | null; title: string; directory: string; time_updated: number }, []>(
          "SELECT id, parent_id, title, directory, time_updated FROM session").all()) {
          const stat = stats.get(row.id);
          if (seen.has(row.id) || stat === undefined) continue;
          units.push({ id: row.id, path: profile.home, version: `v1:${row.time_updated}:${stat.n}:${stat.t}`, size: Math.round(size / 1000), ...(row.parent_id ? { parentId: row.parent_id } : {}), hint: { flavor: "v1", title: row.title, directory: row.directory } });
        }
      }
      return units;
    } finally {
      db.close();
    }
  },
  read(profile, unit, keyOf) {
    const db = open(profile.home);
    if (db === null) return { meta: emptyMeta(), turns: [], images: new Map() };
    try {
      const hint = record(unit.hint);
      const rows = hint.flavor === "v1" ? rows1(db, unit.id) : rows2(db, unit.id);
      const parsed = turnsOf(rows, keyOf);
      const session = db.query<{ title: string | null; directory: string; model: string | null; time_created: number; time_updated: number }, [string]>(
        `SELECT title, directory, model, time_created, time_updated FROM ${hint.flavor === "v1" ? "session" : "session_v2"} WHERE id = ?`).get(unit.id);
      const meta = parsed.meta;
      meta.cwd = session?.directory ?? str(hint.directory) ?? null;
      meta.started_at = isoOf(session?.time_created) ?? meta.started_at;
      meta.updated_at = isoOf(session?.time_updated) ?? meta.updated_at;
      const model = session?.model ? record(parse(session.model)) : {};
      meta.model = str(model.id, model.modelID) ?? meta.model;
      const title = nonEmpty(session?.title);
      if (title !== null && !/^New session - \d{4}-/.test(title)) meta.title = title;
      meta.parent_id = unit.parentId ?? null;
      return parsed;
    } finally {
      db.close();
    }
  },
};

type Message = { id: string; type: string; data: Row };

function rows2(db: Database, sessionId: string): Message[] {
  const parts = hasTable(db, "session_part")
    ? db.query<{ data: string }, [string, string]>("SELECT data FROM session_part WHERE session_id = ? AND message_id = ? ORDER BY ordinal") : null;
  return db.query<{ id: string; type: string; data: string }, [string]>(
    "SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq").all(sessionId).map((row) => {
    const data = parse(row.data);
    if (row.type === "assistant" && parts !== null) {
      const blocks = parts.all(sessionId, row.id);
      if (blocks.length > 0) data.content = [...blocks.map((block) => parse(block.data)), ...(Array.isArray(data.content) ? data.content : [])];
    }
    return { id: row.id, type: row.type, data };
  });
}

/** 1.x rows in the 2.x shape (Ovis adaptMessage1). */
function rows1(db: Database, sessionId: string): Message[] {
  const parts = new Map<string, Row[]>();
  for (const row of db.query<{ message_id: string; data: string }, [string]>(
    "SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created, id").iterate(sessionId)) {
    const list = parts.get(row.message_id) ?? [];
    list.push(parse(row.data));
    parts.set(row.message_id, list);
  }
  const out: Message[] = [];
  for (const row of db.query<{ id: string; data: string }, [string]>(
    "SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id").iterate(sessionId)) {
    const data = parse(row.data);
    const own = parts.get(row.id) ?? [];
    if (data.role === "user") {
      const text = own.filter((part) => part.type === "text" && typeof part.text === "string" && part.synthetic !== true).map((part) => part.text as string).join("\n");
      const files = own.filter((part) => part.type === "file" && typeof part.url === "string").map((part) => ({ type: "file", uri: part.url, mime: part.mime }));
      out.push({ id: row.id, type: "user", data: { time: data.time, text, files } });
      for (const part of own) if (part.type === "compaction") out.push({ id: `${row.id}:c`, type: "compaction-marker", data: {} });
      continue;
    }
    if (data.role !== "assistant") continue;
    const content: Row[] = [];
    for (const part of own) {
      if (part.type === "text" && typeof part.text === "string" && part.synthetic !== true) content.push({ type: "text", text: part.text });
      else if (part.type === "reasoning" && typeof part.text === "string") content.push({ type: "reasoning", text: part.text });
      else if (part.type === "tool" && typeof part.tool === "string") {
        const state = record(part.state);
        const metadata = record(state.metadata);
        const printed = typeof state.output === "string" && state.output.length > 0 ? state.output : typeof metadata.output === "string" ? metadata.output : "";
        const error = typeof state.error === "string" && state.error.length > 0 ? { message: state.error } : state.error;
        content.push({ type: "tool", id: part.callID, name: part.tool, state: { status: state.status, input: state.input, content: printed ? [{ type: "text", text: printed }] : [], error, metadata } });
      }
    }
    const error = record(data.error);
    const message = nonEmpty(record(error.data).message) ?? nonEmpty(error.message);
    out.push({
      id: row.id, type: "assistant",
      data: { time: data.time, content, finish: data.finish, modelID: data.modelID, ...(Object.keys(error).length > 0 ? { error: { type: /abort/i.test(String(error.name ?? "")) ? "aborted" : "error", message: message ?? "" } } : {}) },
    });
    if (data.summary === true && content.some((block) => block.type === "text")) {
      // a 1.x compaction's summary is an assistant message marked `summary`
      const text = content.filter((block) => block.type === "text").map((block) => String(block.text)).join("\n");
      out[out.length - 1] = { id: row.id, type: "compaction", data: { status: "completed", summary: text, time: data.time } };
    }
  }
  return out;
}

function unwrap(body: string): string {
  const match = /^<(shell|subagent)\b[^>]*>\n?([\s\S]*?)\n*<\/\1>\s*$/.exec(body.trim());
  return (match?.[2] ?? body).trim();
}

function turnsOf(rows: Message[], keyOf: (id: string) => string): ParsedSession {
  const meta = emptyMeta();
  const images: ParsedSession["images"] = new Map();
  const turns: ConversationTurn[] = [];
  let settled = false;
  const at = (time: unknown) => isoOf(record(time).created);
  for (const { id, type, data } of rows) {
    const ts = at(data.time);
    if (ts !== null) { meta.started_at ??= ts; meta.updated_at = ts; }
    if (type === "idle") { settled = true; continue; }
    if (type === "user") {
      const parts: ConversationPart[] = [];
      (Array.isArray(data.files) ? data.files : []).map(record).forEach((file, index) => {
        const uri = typeof file.uri === "string" ? /^data:([\w.+/-]+);base64,(.*)$/s.exec(file.uri) : null;
        if (uri !== null && uri[1]!.startsWith("image/")) {
          const ref = `${id}:${index}`;
          images.set(ref, { media_type: uri[1]!, data: uri[2]! });
          parts.push({ kind: "image", media_type: uri[1]!, ref });
        }
      });
      const text = nonEmpty(record(data.metadata).displayText) ?? nonEmpty(data.text);
      if (text !== null) parts.push({ kind: "text", text });
      if (parts.length > 0) turns.push({ role: "user", ts, parts });
      settled = false;
      continue;
    }
    if (type === "shell" && typeof data.command === "string") {
      turns.push({ role: "user", ts, parts: [{ kind: "shell", command: data.command, stdout: stripAnsi(str(record(data.output).output) ?? "") }] });
      continue;
    }
    if (type === "synthetic") {
      const metadata = record(data.metadata);
      if (metadata.source === "shell" && metadata.jobID === undefined) continue;
      const body = typeof data.text === "string" ? unwrap(data.text) : "";
      const label = nonEmpty(data.description)?.trim() ?? null;
      if (metadata.source === "subagent") {
        const child = nonEmpty(metadata.childID);
        turns.push({ role: "user", ts, parts: [{ kind: "task_result", tasks: [{
          id: child ?? id, title: label ?? nonEmpty(metadata.agent) ?? "subagent", agent: nonEmpty(metadata.agent),
          status: metadata.state === "error" ? "failed" : metadata.state === "cancelled" ? "cancelled" : "completed", result: body,
          ...(child !== null ? { subagent: { key: keyOf(child), title: label ?? "Subagent" } } : {}),
        }] }] });
        continue;
      }
      const shown = label !== null && body.length > 0 && body !== label ? `${label}\n${body}` : label ?? body;
      if (shown.length > 0) turns.push({ role: "user", ts, parts: [{ kind: "notice", text: shown, source: nonEmpty(metadata.source) ?? "synthetic" }] });
      continue;
    }
    if (type === "compaction") {
      if (data.status === "completed" || data.summary) turns.push({ role: "user", ts, parts: [{ kind: "compact", text: str(data.summary) ?? "" }] });
      continue;
    }
    if (type !== "assistant") continue;
    meta.model = str(record(data.model).id, data.modelID) ?? meta.model;
    const parts: ConversationPart[] = [];
    for (const value of Array.isArray(data.content) ? data.content : []) {
      const block = record(value);
      if (block.type === "text" && nonEmpty(block.text)) parts.push({ kind: "text", text: block.text as string });
      else if (block.type === "reasoning" && nonEmpty(block.text)) parts.push({ kind: "thinking", text: block.text as string });
      else if (block.type === "tool" && typeof block.name === "string") {
        const state = record(block.state);
        const input = record(state.input);
        const name = block.name;
        const output = state.status === "error"
          ? nonEmpty(record(state.error).message) ?? (typeof state.error === "string" ? state.error : "")
          : (Array.isArray(state.content) ? state.content : []).map(record).filter((item) => item.type === "text").map((item) => String(item.text)).join("\n");
        const part: ToolPart = {
          kind: "tool", name, summary: name === "skill" ? str(input.id, input.name) ?? name : toolSummary(name, input),
          input: JSON.stringify(input, null, 2), output: stripAnsi(name === "subagent" ? unwrap(output) : output),
        };
        const callId = nonEmpty(block.id);
        if (callId !== null) part.call_id = callId;
        part.state = state.status === "completed" ? "ok" : state.status === "error" ? "error" : "pending";
        const exit = record(state.metadata).exit;
        if (state.status === "error" || (typeof exit === "number" && exit !== 0)) part.error = true;
        if (name === "task") {
          const child = nonEmpty(record(state.metadata).sessionId) ?? /session_id:\s*(ses_\w+)/.exec(output)?.[1] ?? null;
          if (child !== null) part.subagent = { key: keyOf(child), title: str(input.description) ?? "Subagent", ...(typeof input.subagent_type === "string" ? { agent_type: input.subagent_type } : {}) };
          part.output = part.output.replace(/\n*<task_metadata>[\s\S]*?<\/task_metadata>\s*$/, "");
        }
        parts.push(part);
      }
    }
    const error = record(data.error);
    if (error.type !== "aborted" && nonEmpty(error.message) !== null) parts.push({ kind: "text", text: `Error: ${error.message as string}`, failed: true });
    let turn = turns.at(-1);
    if (turn === undefined || turn.role !== "assistant" || settled) {
      turn = { role: "assistant", ts, parts: [] };
      turns.push(turn);
    }
    turn.parts.push(...parts);
    const end = isoOf(record(data.time).completed) ?? ts;
    if (end !== null) turn.end_ts = end;
    if (error.type === "aborted") turns.push({ role: "user", ts: end, parts: [{ kind: "notice", text: "Stopped", source: "stopped" }] });
    settled = data.finish === "stop";
  }
  const firstText = turns.find((turn) => turn.role === "user")?.parts.find((part) => part.kind === "text");
  meta.first_prompt = firstText?.kind === "text" ? firstText.text.slice(0, 2000) : "";
  meta.title = meta.first_prompt ? titleFrom(meta.first_prompt) : null;
  return { meta, turns: turns.filter((turn) => turn.parts.length > 0), images };
}
