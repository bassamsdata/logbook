/**
 * How an agent's turn is drawn: its work (tool calls, thinking, commentary) folds into blocks between
 * the words it answers with. From Ovis (src/lib/workBlocks.ts, MIT, © devswha).
 */
import type { ConversationPart, ToolPart } from "../../shared/types.ts";

export type TextPart = Extract<ConversationPart, { kind: "text" }>;

const isProse = (part: ConversationPart): part is TextPart => part.kind === "text" && part.text.trim().length > 0;
export const isAnswer = (part: ConversationPart): part is TextPart => isProse(part) && part.phase !== "commentary";
const isWork = (part: ConversationPart): boolean => part.kind !== "text" || (isProse(part) && part.phase === "commentary");

export type TurnSegment = { kind: "work"; start: number; parts: ConversationPart[] } | { kind: "answer"; start: number; parts: TextPart[] };

export function turnSegments(parts: ConversationPart[]): TurnSegment[] {
  const segments: TurnSegment[] = [];
  parts.forEach((part, index) => {
    const last = segments.at(-1);
    if (isAnswer(part)) {
      if (last?.kind === "answer") last.parts.push(part);
      else segments.push({ kind: "answer", start: index, parts: [part] });
    } else if (isWork(part)) {
      if (last?.kind === "work") last.parts.push(part);
      else segments.push({ kind: "work", start: index, parts: [part] });
    }
  });
  return segments;
}

/**
 * The message a turn ends on: the summary the agent leaves once its work is done, not what it said
 * between its steps. `ended` is false while work follows it (a turn still running, or stopped).
 */
export function finalMessage(segments: readonly TurnSegment[]): { segment: Extract<TurnSegment, { kind: "answer" }>; ended: boolean } | null {
  const at = segments.findLastIndex((segment) => segment.kind === "answer" && segment.parts.some((part) => part.failed !== true));
  const segment = segments[at];
  if (segment?.kind !== "answer") return null;
  return { segment, ended: segments.slice(at + 1).every((later) => later.parts.every((part) => part.kind === "thinking")) };
}

export const answerText = (parts: readonly TextPart[]): string => parts.filter((part) => part.failed !== true).map((part) => part.text).join("\n\n");

type WorkCategory = "edit" | "read" | "command" | "search" | "agent" | "other";
const LABEL: Record<WorkCategory, [string, string]> = {
  edit: ["edit", "edits"], read: ["file read", "file reads"], command: ["command", "commands"],
  search: ["search", "searches"], agent: ["subagent", "subagents"], other: ["other tool", "other tools"],
};

function categorize(part: ToolPart): WorkCategory {
  const lower = part.name.toLowerCase();
  if (part.subagent || /^(task|agent|spawn_agent)$/.test(lower)) return "agent";
  if (/edit|write|patch|create_file|multiedit/.test(lower)) return "edit";
  if (/^(read|view_image|notebookread|cat)$/.test(lower) || /^read/.test(lower)) return "read";
  if (/^(grep|glob|ls|list|find|search|websearch|web_search|webfetch|web_open|toolsearch)/.test(lower)) return "search";
  if (/bash|command|shell|exec|eval|^run$/.test(lower)) return "command";
  return "other";
}

const TODO_TOOLS = /^(todowrite|todo_write|update_plan|todoread|todo)$/i;

export function workSummary(parts: readonly ConversationPart[]): string {
  const counts: Record<WorkCategory, number> = { edit: 0, read: 0, command: 0, search: 0, agent: 0, other: 0 };
  let skills = 0;
  for (const part of parts) {
    if (part.kind === "skill") skills++;
    if (part.kind !== "tool") continue;
    if (part.skill) { skills++; continue; }
    if (TODO_TOOLS.test(part.name)) continue;
    counts[categorize(part)]++;
  }
  return [
    ...(skills > 0 ? [`${skills} skill${skills === 1 ? "" : "s"}`] : []),
    ...(Object.keys(counts) as WorkCategory[]).filter((c) => counts[c] > 0).map((c) => `${counts[c]} ${LABEL[c][counts[c] === 1 ? 0 : 1]}`),
  ].join(" · ");
}

export const workFailed = (parts: readonly ConversationPart[]): number => parts.filter((part) => part.kind === "tool" && part.error === true).length;

/** The verb a row reads with (Ovis src/lib/toolVerbs.ts): Read / Edited / Wrote / Ran, else the tool's own name. */
const VERB_OF: Record<string, string> = {
  read: "Read", edit: "Edited", multiedit: "Edited", notebookedit: "Edited", apply_patch: "Edited", patch: "Edited",
  write: "Wrote", bash: "Ran", exec: "Ran", exec_command: "Ran", shell: "Ran", shell_command: "Ran", local_shell: "Ran",
};

export function toolVerb(part: ToolPart): string | null {
  return VERB_OF[part.name.toLowerCase()] ?? null;
}

export function toolDisplayName(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return `${mcp[2]!.replace(/_/g, " ")} · ${mcp[1]!.replace(/_/g, " ")}`;
  return name;
}
