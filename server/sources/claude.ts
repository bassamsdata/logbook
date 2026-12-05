/**
 * Claude Code transcripts: `<home>/projects/<folder>/<session>.jsonl`, and beside each, the
 * subagents it started in `<session>/subagents/agent-<id>.jsonl` (+ `.meta.json`).
 *
 * The record handling follows Ovis's reader (server/claude-transcript.ts, MIT, © devswha), cut
 * down to what a read-only view needs, plus two things a viewer of whole files must do that a
 * live pane need not: follow the active branch (a rewind leaves the abandoned turns in the file)
 * and keep the history before a /clear (shown as a divider rather than dropped).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { ConversationPart, ConversationTurn, Profile, TaskResult, ToolPart } from "../../shared/types.ts";
import { fileStamp, isoOf, jsonLines, nonEmpty, record, stripAnsi, str, titleFrom, toolSummary, type Row } from "../util.ts";
import { emptyMeta, type ParsedSession, type SessionUnit, type Source } from "./types.ts";

/** Records a viewer never shows, some of them megabytes each: refused before they are parsed. */
const SKIPPED = [
  '{"type":"api-request', '{"type":"data-flow', '{"type":"atis-latch', '{"type":"file-history', '{"type":"cost-state',
  '{"type":"session-owner', '{"type":"tools-used', '{"type":"mode"', '{"type":"permission-mode"', '{"type":"bridge-session',
  '{"type":"last-prompt', '{"type":"derived-from', '{"type":"progress"',
];
const shown = (line: string): boolean => !SKIPPED.some((prefix) => line.startsWith(prefix))
  && !line.includes('"type":"prompt_snapshot"') && !line.includes('"type":"deferred_tools_record"');

/**
 * A refused record can still be a link of the conversation's chain (an attachment is a message of its
 * own), so it leaves a stub with its own and its parent's id, read without parsing the line: the
 * parent leads the line, and the record's own `uuid` follows any nested object (those keys precede it).
 */
function stubOf(line: string): Row | null {
  const parent = /^\{"parentUuid":(?:null|"([^"]+)")/.exec(line);
  if (parent === null) return null;
  const at = line.lastIndexOf('"uuid":"');
  if (at === -1) return null;
  const end = line.indexOf('"', at + 8);
  const sidechain = line.startsWith('"isSidechain":true', line.indexOf(",") + 1);
  return { type: "stub", uuid: line.slice(at + 8, end), parentUuid: parent[1] ?? null, ...(sidechain ? { isSidechain: true } : {}) };
}

const SUBAGENT_TOOLS = new Set(["Task", "Agent"]);

export const claudeSource: Source = {
  agent: "claude",
  watchRoots: (profile) => [join(profile.home, "projects")],
  list(profile) {
    const root = join(profile.home, "projects");
    const units: SessionUnit[] = [];
    let folders: string[];
    try { folders = readdirSync(root); } catch { return units; }
    for (const folder of folders) {
      const dir = join(root, folder);
      let names: string[];
      try { names = readdirSync(dir); } catch { continue; }
      for (const name of names) {
        if (name.endsWith(".jsonl")) {
          const path = join(dir, name);
          const stamp = fileStamp(path);
          if (stamp === null || stamp.size === 0) continue;
          units.push({ id: name.slice(0, -6), path, version: `${stamp.mtimeMs}:${stamp.size}`, size: stamp.size });
        } else if (!name.includes(".")) {
          // a session's own folder: its subagents' transcripts
          const sub = join(dir, name, "subagents");
          let agents: string[];
          try { agents = readdirSync(sub); } catch { continue; }
          for (const agent of agents) {
            if (!agent.startsWith("agent-") || !agent.endsWith(".jsonl")) continue;
            const path = join(sub, agent);
            const stamp = fileStamp(path);
            if (stamp === null || stamp.size === 0) continue;
            const agentId = agent.slice(0, -6);
            units.push({
              id: `${name}/${agentId}`, path, version: `${stamp.mtimeMs}:${stamp.size}`, size: stamp.size, parentId: name,
              hint: readMeta(join(sub, `${agentId}.meta.json`)),
            });
          }
        }
      }
    }
    return units;
  },
  read(_profile, unit, keyOf) {
    const subagents = unit.parentId === undefined ? subagentsOf(unit.path, unit.id) : new Map();
    const parsed = parseClaude(unit.path, (toolUseId) => {
      const found = subagents.get(toolUseId);
      return found === undefined ? undefined : { key: keyOf(`${unit.id}/${found.agentId}`), title: found.title, agent_type: found.agentType };
    });
    if (unit.parentId !== undefined) {
      parsed.meta.parent_id = unit.parentId;
      const hint = record(unit.hint);
      const described = nonEmpty(hint.description) ?? nonEmpty(hint.name);
      if (described !== null) parsed.meta.title = described;
    }
    return parsed;
  },
};

function readMeta(path: string): Row {
  try { return record(JSON.parse(readFileSync(path, "utf8"))); } catch { return {}; }
}

interface SubagentInfo { agentId: string; title: string; agentType?: string }

function subagentsOf(path: string, id: string): Map<string, SubagentInfo> {
  const map = new Map<string, SubagentInfo>();
  const dir = join(path.slice(0, -basename(path).length), id, "subagents");
  if (!existsSync(dir)) return map;
  let names: string[];
  try { names = readdirSync(dir); } catch { return map; }
  for (const name of names) {
    if (!name.endsWith(".meta.json")) continue;
    const meta = readMeta(join(dir, name));
    const toolUseId = str(meta.toolUseId);
    if (toolUseId === undefined) continue;
    map.set(toolUseId, {
      agentId: name.slice(0, -".meta.json".length),
      title: nonEmpty(meta.description) ?? nonEmpty(meta.name) ?? "Subagent",
      agentType: str(meta.agentType),
    });
  }
  return map;
}

const isToolResults = (entry: Row): boolean => {
  const content = record(entry.message).content;
  return entry.type === "user" && Array.isArray(content) && content.length > 0 && content.every((block) => record(block).type === "tool_result");
};

/** The records of the branch the session ended on: a rewind leaves the turns it abandoned in the file. */
export function activeBranch(entries: Row[]): Row[] {
  const byUuid = new Map<string, Row>();
  for (const entry of entries) if (typeof entry.uuid === "string" && entry.isSidechain !== true) byUuid.set(entry.uuid, entry);
  let leaf: Row | undefined;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (typeof entry.uuid === "string" && entry.isSidechain !== true && (entry.type === "user" || entry.type === "assistant")) { leaf = entry; break; }
  }
  if (leaf === undefined) return entries;
  const onPath = new Set<string>();
  for (let at: Row | undefined = leaf; at !== undefined;) {
    const id = at.uuid as string;
    if (onPath.has(id)) break;
    onPath.add(id);
    // a compaction starts a new chain whose root names the record it continues
    const parent: string | undefined = str(at.parentUuid) ?? str(at.logicalParentUuid);
    at = parent === undefined ? undefined : byUuid.get(parent);
  }
  const after = entries.indexOf(leaf);
  return entries.filter((entry, index) => {
    if (entry.isSidechain === true) return false;
    if (typeof entry.uuid !== "string") return true;
    if (onPath.has(entry.uuid)) return true;
    // parallel tool calls: each result hangs off its own call, beside the path the next call continues
    if (isToolResults(entry) && onPath.has(str(entry.parentUuid) ?? "")) return true;
    // what was written after the last message (a hook summary, a slash command's notice) hangs off it
    return index > after && entry.type !== "user" && entry.type !== "assistant";
  });
}

const STOP = /^\[Request interrupted by user( for tool use)?\]$/;

export function unwrapPastes(text: string): string {
  let changed = false;
  const visible = text.replace(/<pasted_content id="([^"\r\n]+)">\r?\n([\s\S]*?)\r?\n<\/pasted_content(?: id="[^"\r\n]+")?>/g, (_whole, _id: string, body: string) => {
    changed = true;
    return body;
  });
  return changed ? visible.replace(/^\n+|\n+$/g, "") : text;
}

const tag = (text: string, name: string): string | null => {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return match === null ? null : match[1]!;
};

/** `/name args` from Claude Code's echo of a slash command, or null. */
function slashCommand(text: string): string | null {
  const name = tag(text, "command-name");
  if (name === null || !/^\s*(<command-(name|message|args)>[\s\S]*?<\/command-\2>\s*)+$/.test(text)) return null;
  const args = (tag(text, "command-args") ?? "").trim();
  const command = name.trim().startsWith("/") ? name.trim() : `/${name.trim()}`;
  return args.length > 0 ? `${command} ${args}` : command;
}

/** a task notification's fields are XML-escaped */
const unescapeXml = (text: string): string => text.replace(/&(lt|gt|quot|apos|#39|amp);/g, (_, e: string) => ({ lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" })[e]!);

function taskNotification(text: string): TaskResult & { toolUseId: string | null } | null {
  const block = text.trim();
  if (!block.startsWith("<task-notification>")) return null;
  const id = tag(block, "task-id")?.trim();
  const summary = unescapeXml(tag(block, "summary")?.trim() ?? "Background task");
  if (!id) return null;
  const raw = tag(block, "status")?.trim();
  const from = block.indexOf("<result>");
  const to = block.lastIndexOf("</result>");
  const agent = /^Agent "([^"]+)"/.exec(summary)?.[1] ?? null;
  return {
    id, title: summary, agent,
    status: raw === "completed" ? "completed" : raw === "failed" || raw === "error" ? "failed" : raw === undefined ? "completed" : "cancelled",
    result: from !== -1 && to > from ? unescapeXml(block.slice(from + 8, to).trim()) : "",
    toolUseId: tag(block, "tool-use-id")?.trim() ?? null,
  };
}

const resultText = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content)
  ? content.map((part) => typeof record(part).text === "string" ? record(part).text as string : "").filter((t) => t.length > 0).join("\n") : "";

const imageOf = (block: unknown): { media_type: string; data: string } | null => {
  const b = record(block);
  const source = record(b.source);
  if (b.type !== "image" || source.type !== "base64" || typeof source.data !== "string") return null;
  return { media_type: str(source.media_type) ?? "image/png", data: source.data };
};

export function parseClaude(path: string, subagentOf: (toolUseId: string) => ToolPart["subagent"]): ParsedSession {
  const meta = emptyMeta();
  const images: ParsedSession["images"] = new Map();
  const all: Row[] = [];
  let customTitle: string | null = null;
  let aiTitle: string | null = null;
  let summaryTitle: string | null = null;
  // the stub of a refused line is pushed before the next shown record is, so the order holds
  const want = (line: string): boolean => {
    if (shown(line)) return true;
    const stub = stubOf(line);
    if (stub !== null) all.push(stub);
    return false;
  };
  for (const entry of jsonLines(path, want)) {
    if (entry.type === "custom-title") { customTitle = nonEmpty(entry.customTitle) ?? customTitle; continue; }
    if (entry.type === "ai-title") { aiTitle = nonEmpty(entry.aiTitle) ?? aiTitle; continue; }
    if (entry.type === "summary") { summaryTitle = nonEmpty(entry.summary) ?? summaryTitle; continue; }
    all.push(entry);
  }

  const turns: ConversationTurn[] = [];
  const pending = new Map<string, ToolPart>();
  const noticed = new Set<string>();
  let atWork = false;

  const noticeAt = (): number => atWork && turns.at(-1)?.role === "assistant" ? turns.length - 1 : turns.length;
  const notice = (ts: string | null, part: ConversationPart): void => { turns.splice(noticeAt(), 0, { role: "user", ts, parts: [part] }); };
  const prompt = (ts: string | null, parts: ConversationPart[]): void => {
    atWork = false;
    turns.push({ role: "user", ts, parts });
  };
  const assistantTurn = (ts: string | null): ConversationTurn => {
    const last = turns.at(-1);
    if (last !== undefined && last.role === "assistant") return last;
    const turn: ConversationTurn = { role: "assistant", ts, parts: [] };
    turns.push(turn);
    return turn;
  };
  const taskResult = (ts: string | null, text: string): boolean => {
    const task = taskNotification(text);
    if (task === null) return false;
    if (noticed.has(task.id)) return true;
    noticed.add(task.id);
    const { toolUseId, ...card } = task;
    const subagent = toolUseId === null ? undefined : subagentOf(toolUseId);
    notice(ts, { kind: "task_result", tasks: [subagent === undefined ? card : { ...card, subagent }] });
    return true;
  };
  /** a user string that is the runtime's, not typed: true when handled */
  const runtimeText = (ts: string | null, text: string): boolean => {
    const trimmed = text.trim();
    if (trimmed.startsWith("<system-reminder>") || trimmed.startsWith("<local-command-caveat>")) return true;
    if (taskResult(ts, trimmed)) return true;
    const command = slashCommand(trimmed);
    if (command !== null) { prompt(ts, [{ kind: "text", text: command }]); return true; }
    if (trimmed.startsWith("<local-command-std")) {
      const out = stripAnsi([tag(trimmed, "local-command-stdout"), tag(trimmed, "local-command-stderr")].filter((s) => s !== null).join("\n")).trim();
      if (out.length > 0) notice(ts, { kind: "notice", text: out, source: "local-command" });
      return true;
    }
    if (trimmed.startsWith("<bash-input>") || trimmed.startsWith("<bash-stdout>") || trimmed.startsWith("<bash-stderr>")) {
      const input = tag(trimmed, "bash-input");
      const stdout = tag(trimmed, "bash-stdout");
      const stderr = tag(trimmed, "bash-stderr");
      const last = turns.at(-1)?.parts[0];
      if (input !== null) prompt(ts, [{ kind: "shell", command: input, ...(stdout !== null ? { stdout: stripAnsi(stdout) } : {}), ...(stderr !== null ? { stderr: stripAnsi(stderr) } : {}) }]);
      else if (last?.kind === "shell" && last.stdout === undefined) {
        if (stdout !== null) last.stdout = stripAnsi(stdout);
        if (stderr !== null) last.stderr = stripAnsi(stderr);
      }
      return true;
    }
    return false;
  };

  for (const entry of activeBranch(all)) {
    const ts = isoOf(entry.timestamp);
    if (ts !== null) {
      meta.started_at ??= ts;
      meta.updated_at = ts;
    }
    if (meta.cwd === null && typeof entry.cwd === "string") meta.cwd = entry.cwd;
    if (typeof entry.gitBranch === "string" && entry.gitBranch !== "HEAD" && entry.gitBranch.length > 0) meta.git_branch = entry.gitBranch;
    if (entry.isMeta === true) continue;
    const message = record(entry.message);
    const content = message.content;

    if (entry.isCompactSummary === true) {
      notice(ts, { kind: "compact", text: typeof content === "string" ? content : resultText(content) });
      continue;
    }

    if (entry.type === "queue-operation") {
      if (entry.operation === "enqueue" && typeof entry.content === "string") taskResult(ts, entry.content);
      continue;
    }

    if (entry.type === "attachment") {
      const attachment = record(entry.attachment);
      if (attachment.type !== "queued_command" || typeof attachment.prompt !== "string") continue;
      if (attachment.commandMode === "task-notification") { taskResult(ts, attachment.prompt); continue; }
      const origin = record(attachment.origin);
      if (attachment.commandMode === "prompt" && (origin.kind === undefined || origin.kind === "human") && attachment.prompt.trim()) {
        if (!runtimeText(ts, attachment.prompt)) prompt(ts, [{ kind: "text", text: unwrapPastes(attachment.prompt) }]);
      }
      continue;
    }

    if (entry.type === "system") {
      const text = typeof entry.content === "string" ? stripAnsi(entry.content).trim() : "";
      if (entry.subtype === "local_command") {
        if (!runtimeText(ts, text) && text.length > 0) notice(ts, { kind: "notice", text, source: "local-command" });
      } else if (entry.subtype === "informational" || entry.subtype === "model_consent_fallback") {
        if (text.length > 0) notice(ts, { kind: "notice", text, source: "informational" });
      } else if (entry.subtype === "away_summary") {
        if (text.length > 0) notice(ts, { kind: "notice", text, source: "away-summary" });
      } else if (entry.subtype === "api_error") {
        const error = record(entry.error);
        const said = text || nonEmpty(error.message) || nonEmpty(record(error.error).message) || "";
        notice(ts, { kind: "notice", text: said.length > 0 ? said : "The API request failed; Claude Code retried it.", source: "api-error" });
      }
      continue;
    }

    if (entry.type === "user") {
      if (typeof content === "string") {
        if (/^\s*<command-name>\s*\/clear\s*<\/command-name>/.test(content) || /^\s*<command-message>clear<\/command-message>\s*<command-name>\/clear/.test(content)) {
          notice(ts, { kind: "notice", text: "Context cleared with /clear. The conversation below started fresh.", source: "clear" });
          continue;
        }
        if (runtimeText(ts, content)) continue;
        if (content.trim().length > 0) prompt(ts, [{ kind: "text", text: unwrapPastes(content) }]);
        continue;
      }
      if (!Array.isArray(content)) continue;
      const said: string[] = [];
      const pictures: ConversationPart[] = [];
      let stop = false;
      content.forEach((value, index) => {
        const block = record(value);
        if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
          const tool = pending.get(block.tool_use_id);
          if (tool === undefined) return;
          pending.delete(block.tool_use_id);
          const output = resultText(block.content);
          tool.output = output.length === 0 && typeof entry.toolUseResult === "string" ? entry.toolUseResult : output;
          tool.state = block.is_error === true ? "error" : "ok";
          if (block.is_error === true) tool.error = true;
          if (tool.skill) tool.skill.status = block.is_error === true ? "failed" : "loaded";
          if (Array.isArray(block.content)) {
            const shown = block.content.flatMap((inner, at) => {
              const image = imageOf(inner);
              if (image === null) return [];
              const ref = `${entry.uuid}:${index}:${at}`;
              images.set(ref, image);
              return [{ media_type: image.media_type, ref }];
            });
            if (shown.length > 0) tool.images = shown;
          }
          return;
        }
        if (block.type === "text" && typeof block.text === "string") {
          const text = block.text;
          if (STOP.test(text.trim())) { stop = true; return; }
          if (runtimeText(ts, text)) return;
          said.push(text);
          return;
        }
        const image = imageOf(block);
        if (image !== null) {
          const ref = `${entry.uuid}:${index}`;
          images.set(ref, image);
          pictures.push({ kind: "image", media_type: image.media_type, ref });
        }
      });
      if (stop) {
        atWork = false;
        turns.push({ role: "user", ts, parts: [{ kind: "notice", text: "Stopped", source: "stopped" }] });
        continue;
      }
      const text = said.join("\n").trim();
      if (text.length > 0 || pictures.length > 0) prompt(ts, [...pictures, ...(text.length > 0 ? [{ kind: "text" as const, text: unwrapPastes(text) }] : [])]);
      continue;
    }

    if (entry.type === "assistant" && Array.isArray(content)) {
      const model = str(message.model);
      if (model !== undefined && model !== "<synthetic>") meta.model = model;
      const turn = assistantTurn(ts);
      if (ts !== null) turn.end_ts = ts;
      const stopReason = message.stop_reason;
      atWork = stopReason === "tool_use" || (stopReason == null && content.some((block) => record(block).type === "tool_use"));
      for (const value of content) {
        const block = record(value);
        if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
          turn.parts.push(entry.isApiErrorMessage === true ? { kind: "text", text: block.text, failed: true } : { kind: "text", text: block.text });
        } else if (block.type === "thinking") {
          const thinking = str(block.thinking, block.text) ?? "";
          if (thinking.trim().length > 0) turn.parts.push({ kind: "thinking", text: thinking });
        } else if (block.type === "tool_use" && typeof block.name === "string") {
          const input = record(block.input);
          const part: ToolPart = { kind: "tool", name: block.name, summary: toolSummary(block.name, input), input: JSON.stringify(input, null, 2), output: "" };
          const id = str(block.id);
          if (id !== undefined) { part.call_id = id; part.state = "pending"; pending.set(id, part); }
          if (block.name === "Skill" && typeof input.skill === "string") {
            part.skill = { name: input.skill, status: "requested" };
            part.summary = input.skill;
          }
          if (SUBAGENT_TOOLS.has(block.name) && id !== undefined) {
            const subagent = subagentOf(id);
            if (subagent !== undefined) part.subagent = subagent;
          }
          turn.parts.push(part);
        }
      }
    }
  }

  meta.title = customTitle ?? aiTitle ?? summaryTitle;
  const firstPrompt = turns.find((turn) => turn.role === "user" && turn.parts.some((part) => part.kind === "text"));
  const firstText = firstPrompt?.parts.find((part) => part.kind === "text");
  meta.first_prompt = firstText?.kind === "text" ? firstText.text.slice(0, 2000) : "";
  if (meta.title === null && meta.first_prompt) meta.title = titleFrom(meta.first_prompt);
  return { meta, turns: turns.filter((turn) => turn.parts.length > 0), images };
}
