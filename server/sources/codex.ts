/**
 * Codex rollouts: `<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl`, and zstd-packed
 * ones in `archived_sessions/`. Thread names come from `session_index.jsonl`.
 *
 * A current Codex writes each finished item as an `item_completed` event (the person's message, the
 * agent's, each command with its output, each file change with its diff): those read cleanly, where
 * its raw response items wrap every command in a JavaScript `exec` script. A rollout without such
 * events is read from its response items and messages, as Ovis's reader does (server/codex.ts, MIT).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationPart, ConversationTurn, Profile, ToolPart } from "../../shared/types.ts";
import { fileStamp, isoOf, jsonLines, nonEmpty, record, str, stripAnsi, titleFrom, toolSummary, type Row } from "../util.ts";
import { emptyMeta, type ParsedSession, type SessionUnit, type Source } from "./types.ts";

const ROLLOUT = /^rollout-[\dT:-]+-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl(\.zst)?$/i;

function threadNames(home: string): Map<string, string> {
  const names = new Map<string, string>();
  let text: string;
  try { text = readFileSync(join(home, "session_index.jsonl"), "utf8"); } catch { return names; }
  for (const line of text.split("\n")) {
    try {
      const row = record(JSON.parse(line));
      const id = str(row.id), name = nonEmpty(row.thread_name);
      if (id !== undefined && name !== null) names.set(id.toLowerCase(), name.trim());
    } catch { /* a torn line */ }
  }
  return names;
}

function walk(dir: string, out: string[], depth = 0): void {
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (ROLLOUT.test(name)) out.push(join(dir, name));
    else if (depth < 3 && /^\d+$/.test(name)) walk(join(dir, name), out, depth + 1);
  }
}

export const codexSource: Source = {
  agent: "codex",
  watchRoots: (profile) => [join(profile.home, "sessions"), join(profile.home, "session_index.jsonl")],
  list(profile) {
    const names = threadNames(profile.home);
    const files: string[] = [];
    walk(join(profile.home, "sessions"), files);
    walk(join(profile.home, "archived_sessions"), files, 3);
    const units = new Map<string, SessionUnit>();
    for (const path of files) {
      const id = ROLLOUT.exec(path.split("/").at(-1)!)![1]!.toLowerCase();
      const stamp = fileStamp(path);
      if (stamp === null || stamp.size === 0) continue;
      // a thread paginated over several files, or both live and archived: the newest file holds it
      const known = units.get(id);
      if (known !== undefined && known.version > `${stamp.mtimeMs}`) continue;
      units.set(id, { id, path, version: `${stamp.mtimeMs}:${stamp.size}:${names.get(id) ?? ""}`, size: stamp.size, hint: { name: names.get(id) } });
    }
    return [...units.values()];
  },
  read(_profile, unit) {
    const parsed = parseCodex(unit.path);
    const name = nonEmpty(record(unit.hint).name);
    if (name !== null) parsed.meta.title = name;
    return parsed;
  },
};

function* rolloutEntries(path: string): Generator<Row> {
  if (!path.endsWith(".zst")) { yield* jsonLines(path); return; }
  const text = Buffer.from(Bun.zstdDecompressSync(readFileSync(path))).toString("utf8");
  for (const line of text.split("\n")) {
    try { const row = JSON.parse(line); if (row && typeof row === "object") yield row as Row; } catch { /* torn */ }
  }
}

/** What Codex puts in the person's seat that nobody typed: its context, instructions and skill files. */
const INJECTED = /^\s*(<environment_context>|<user_instructions>|<permissions instructions>|<collaboration_mode>|# AGENTS\.md instructions|<INSTRUCTIONS>|<skill>|<turn_aborted>|<user_shell_command>)/;

const textOf = (content: unknown, joiner = ""): string => typeof content === "string" ? content : Array.isArray(content)
  ? content.map((block) => { const b = record(block); return str(b.text, b.input_text, b.output_text) ?? ""; }).join(joiner) : "";

/** `/bin/zsh -lc 'cmd'` → `cmd` */
function commandLine(command: unknown): string {
  if (typeof command === "string") return command;
  if (!Array.isArray(command)) return "";
  const words = command.map(String);
  const flag = words.findIndex((word) => /^-l?c$/.test(word));
  return flag !== -1 && flag === words.length - 2 ? words[flag + 1]! : words.join(" ");
}

const pathOf = (value: unknown): string => typeof value === "string" ? value.replace(/^file:\/\//, "") : "";

export function codexCallFailed(output: string): boolean {
  const head = output.slice(0, 2000);
  if (/^Script completed\b/m.test(head)) return false;
  if (/^Script failed\b/m.test(head) || /apply_patch verification failed/.test(head)) return true;
  const code = /^(?:Process exited with code|Exit code:) (\d+)$/m.exec(head) ?? /"exit_code":\s*(\d+)/.exec(head);
  return code !== null && code[1] !== "0";
}

/** Response-item calls an item event already shows, or that are the harness's plumbing. */
const COVERED_BY_ITEMS = new Set(["exec", "exec_command", "apply_patch", "shell", "local_shell", "wait", "write_stdin", "sleep", "web_search_call", "view_image"]);

export function parseCodex(path: string): ParsedSession {
  const meta = emptyMeta();
  const images: ParsedSession["images"] = new Map();
  const entries = [...rolloutEntries(path)];
  const itemMode = entries.some((entry) => entry.type === "event_msg" && record(entry.payload).type === "item_completed"
    && ["UserMessage", "AgentMessage"].includes(String(record(record(entry.payload).item).type)));
  const legacyUserEvents = entries.some((entry) => entry.type === "event_msg" && record(entry.payload).type === "user_message");
  // an item event carries the id of the call it reports: that raw call is not drawn twice
  const itemIds = new Set(entries.flatMap((entry) => {
    const payload = record(entry.payload);
    const id = entry.type === "event_msg" && payload.type === "item_completed" ? str(record(payload.item).id) : undefined;
    return id === undefined ? [] : [id];
  }));

  const turns: ConversationTurn[] = [];
  const calls = new Map<string, ToolPart>();
  let startedAt: string | null = null;
  let rootTurn: string | null = null;
  const assistant = (ts: string | null): ConversationTurn => {
    let turn = turns.at(-1);
    if (turn?.role !== "assistant") {
      turn = { role: "assistant", ts: startedAt ?? ts, parts: [] };
      turns.push(turn);
    }
    if (ts !== null) turn.end_ts = ts;
    return turn;
  };
  const user = (ts: string | null, parts: ConversationPart[]): void => {
    if (parts.length > 0) turns.push({ role: "user", ts, parts });
  };
  const addTool = (ts: string | null, part: ToolPart): void => { assistant(ts).parts.push(part); };

  for (const entry of entries) {
    const ts = isoOf(entry.timestamp);
    if (ts !== null) { meta.started_at ??= ts; meta.updated_at = ts; }
    const payload = record(entry.payload);

    if (entry.type === "session_meta") {
      meta.cwd ??= str(payload.cwd) ?? null;
      const git = record(payload.git);
      meta.git_branch ??= str(git.branch) ?? null;
      meta.parent_id = str(payload.parent_thread_id)?.toLowerCase() ?? meta.parent_id;
      if (meta.parent_id === null) {
        const spawn = record(record(record(payload.source).subagent).thread_spawn);
        meta.parent_id = str(spawn.parent_thread_id)?.toLowerCase() ?? null;
      }
      continue;
    }
    if (entry.type === "turn_context") {
      meta.model = str(payload.model) ?? meta.model;
      meta.cwd ??= str(payload.cwd) ?? null;
      continue;
    }

    if (entry.type === "event_msg") {
      const kind = payload.type;
      if (kind === "task_started") {
        startedAt = isoOf(payload.started_at) ?? ts;
        rootTurn = str(payload.root_turn_id, payload.turn_id) ?? null;
        continue;
      }
      if (kind === "thread_settings_applied") {
        meta.model = str(record(payload.thread_settings).model) ?? meta.model;
        continue;
      }
      if (kind === "task_complete" || kind === "turn_aborted") {
        const own = !payload.turn_id || !payload.root_turn_id || payload.turn_id === payload.root_turn_id || payload.turn_id === rootTurn;
        const failure = kind === "task_complete" && own ? nonEmpty(record(payload.error).message) : null;
        if (failure !== null) assistant(ts).parts.push({ kind: "text", text: `Error: ${failure}`, failed: true });
        const last = turns.at(-1);
        if (last?.role === "assistant" && ts !== null) last.end_ts = ts;
        startedAt = null;
        if (kind === "turn_aborted" && payload.reason === "interrupted" && own) {
          turns.push({ role: "user", ts, parts: [{ kind: "notice", text: "Stopped", source: "stopped" }] });
        }
        continue;
      }
      if (!itemMode) {
        if (kind === "user_message" && (!payload.kind || payload.kind === "plain")) {
          const text = textOf(payload.message);
          if (text.trim() && !INJECTED.test(text)) user(ts, [{ kind: "text", text }]);
        } else if (kind === "agent_message" && !entries.some((e) => e.type === "response_item" && record(e.payload).type === "message" && record(e.payload).role === "assistant")) {
          const text = textOf(payload.message);
          if (text.trim()) assistant(ts).parts.push({ kind: "text", text, ...(payload.phase === "commentary" || payload.phase === "final_answer" ? { phase: payload.phase } : {}) });
        }
        continue;
      }
      if (kind !== "item_completed") continue;
      const item = record(payload.item);
      switch (item.type) {
        case "UserMessage": {
          const content = Array.isArray(item.content) ? item.content.map(record) : [];
          const text = content.filter((block) => block.type === "text").map((block) => str(block.text) ?? "").join("");
          const pictures: ConversationPart[] = content.filter((block) => block.type === "local_image" || block.type === "image").flatMap((block) => {
            const where = pathOf(str(block.path, block.url, block.image_url));
            return where ? [{ kind: "text" as const, text: `![image](${where})` }] : [];
          });
          if (!INJECTED.test(text)) user(ts, [...(text.trim() ? [{ kind: "text" as const, text }] : []), ...pictures]);
          break;
        }
        case "AgentMessage": {
          const text = Array.isArray(item.content) ? item.content.map((block) => str(record(block).text) ?? "").join("") : "";
          if (text.trim()) assistant(ts).parts.push({ kind: "text", text, ...(item.phase === "commentary" || item.phase === "final_answer" ? { phase: item.phase } : {}) });
          break;
        }
        case "Reasoning": {
          const text = [...(Array.isArray(item.summary_text) ? item.summary_text : []), ...(Array.isArray(item.raw_content) ? item.raw_content : [])]
            .map((piece) => typeof piece === "string" ? piece : str(record(piece).text) ?? "").filter(Boolean).join("\n\n");
          if (text.trim()) assistant(ts).parts.push({ kind: "thinking", text });
          break;
        }
        case "CommandExecution": {
          const command = commandLine(item.command);
          const cwd = pathOf(item.cwd);
          const part: ToolPart = { kind: "tool", name: "exec_command", summary: command.split("\n")[0]!.slice(0, 160), input: JSON.stringify({ command, ...(cwd ? { cwd } : {}) }, null, 2), output: stripAnsi(str(item.aggregated_output) ?? "") };
          const exit = item.exit_code;
          if ((typeof exit === "number" && exit !== 0) || item.status === "failed" || item.status === "declined") { part.error = true; part.state = "error"; } else part.state = "ok";
          if (typeof exit === "number" && exit !== 0) part.output = `${part.output}${part.output.endsWith("\n") || part.output === "" ? "" : "\n"}Exit code ${exit}`;
          addTool(ts, part);
          break;
        }
        case "FileChange": {
          const changes = record(item.changes);
          const diffs = Object.entries(changes).map(([file, change]) => ({ path: file, kind: str(record(change).type) ?? "update", diff: str(record(change).unified_diff, record(change).content) ?? "" }));
          const part: ToolPart = {
            kind: "tool", name: "apply_patch", summary: diffs.map((diff) => diff.path.split("/").at(-1)).join(", ").slice(0, 160),
            input: JSON.stringify({ files: diffs.map((diff) => diff.path) }, null, 2), output: [str(item.stdout), str(item.stderr)].filter(Boolean).join("\n"), diffs,
          };
          if (item.status === "failed" || item.status === "declined") { part.error = true; part.state = "error"; } else part.state = "ok";
          addTool(ts, part);
          break;
        }
        case "McpToolCall": {
          const args = record(item.arguments);
          const result = record(item.result);
          const name = `mcp__${str(item.server) ?? "mcp"}__${str(item.tool) ?? "tool"}`;
          const part: ToolPart = { kind: "tool", name, summary: nonEmpty(args.title) ?? toolSummary(name, args), input: JSON.stringify(args, null, 2), output: textOf(result.content, "\n") || (item.error ? JSON.stringify(item.error) : "") };
          if (result.isError === true || item.status === "failed") { part.error = true; part.state = "error"; } else part.state = "ok";
          addTool(ts, part);
          break;
        }
        case "WebSearch":
        case "Extension": {
          if (item.type === "Extension" && !String(item.kind ?? "").startsWith("web")) {
            addTool(ts, { kind: "tool", name: String(item.kind ?? "extension"), summary: String(item.kind ?? ""), input: JSON.stringify(item, null, 2), output: "", state: "ok" });
            break;
          }
          const action = record(item.action);
          const query = str(item.query, action.query, action.url) ?? "";
          const results = Array.isArray(item.results) ? item.results.map(record).map((r) => `- [${str(r.title) ?? str(r.url)}](${str(r.url)})${r.snippet ? ` — ${String(r.snippet)}` : ""}`).join("\n") : "";
          addTool(ts, { kind: "tool", name: action.type === "openPage" ? "web_open" : "web_search", summary: query.slice(0, 160), input: JSON.stringify({ query, ...action }, null, 2), output: results, state: "ok" });
          break;
        }
        case "ImageView":
          addTool(ts, { kind: "tool", name: "view_image", summary: pathOf(item.path), input: JSON.stringify({ path: pathOf(item.path) }, null, 2), output: "", state: "ok" });
          break;
        case "ContextCompaction":
          turns.push({ role: "user", ts, parts: [{ kind: "compact", text: "" }] });
          break;
        default:
          break;
      }
      continue;
    }

    if (entry.type !== "response_item") continue;
    const kind = payload.type;
    if (kind === "compaction" && !itemMode) { turns.push({ role: "user", ts, parts: [{ kind: "compact", text: textOf(payload.summary) }] }); continue; }
    if (kind === "message") {
      if (itemMode) continue;
      if (payload.role === "user" && !legacyUserEvents) {
        const text = textOf(payload.content, "\n");
        if (text.trim() && !INJECTED.test(text)) user(ts, [{ kind: "text", text }]);
      } else if (payload.role === "assistant") {
        const text = textOf(payload.content);
        if (text.trim()) assistant(ts).parts.push({ kind: "text", text, ...(payload.phase === "commentary" || payload.phase === "final_answer" ? { phase: payload.phase } : {}) });
      }
      continue;
    }
    if (kind === "reasoning") {
      if (itemMode) continue;
      const text = textOf(payload.summary, "\n\n");
      if (text.trim()) assistant(ts).parts.push({ kind: "thinking", text });
      continue;
    }
    if (kind === "function_call" || kind === "custom_tool_call") {
      const name = str(payload.name) ?? "tool";
      if (itemMode && (COVERED_BY_ITEMS.has(name) || itemIds.has(str(payload.call_id) ?? ""))) continue;
      const raw = kind === "function_call" ? payload.arguments : payload.input;
      let args: Row = {};
      if (typeof raw === "string") { try { args = record(JSON.parse(raw)); } catch { /* a patch or script */ } } else args = record(raw);
      const part: ToolPart = {
        kind: "tool", name, summary: (Object.keys(args).length > 0 ? toolSummary(name, args) : (typeof raw === "string" ? raw.split("\n")[0]! : name)).slice(0, 160),
        input: Object.keys(args).length > 0 ? JSON.stringify(args, null, 2) : String(raw ?? ""), output: "",
      };
      const callId = str(payload.call_id);
      if (callId !== undefined) { part.call_id = callId; part.state = "pending"; calls.set(callId, part); }
      addTool(ts, part);
      continue;
    }
    if (kind === "function_call_output" || kind === "custom_tool_call_output") {
      const tool = calls.get(str(payload.call_id) ?? "");
      if (tool === undefined) continue;
      const output = textOf(payload.output, "");
      const body = typeof payload.output === "string" ? payload.output : output || textOf(record(payload.output).content, "\n");
      tool.output = stripAnsi(body);
      if (codexCallFailed(body)) tool.error = true;
      delete tool.state;
      continue;
    }
  }

  const firstText = turns.find((turn) => turn.role === "user")?.parts.find((part) => part.kind === "text");
  meta.first_prompt = firstText?.kind === "text" ? firstText.text.slice(0, 2000) : "";
  meta.title = meta.first_prompt ? titleFrom(meta.first_prompt) : null;
  return { meta, turns: turns.filter((turn) => turn.parts.length > 0), images };
}
